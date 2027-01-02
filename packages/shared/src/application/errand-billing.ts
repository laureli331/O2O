import { calculateCommissionFen } from '../contracts/commission-policy';
import { isCnyFen } from '../contracts/money';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const fen = (v: unknown): v is number => integer(v) && v >= 0;
const time = (v: unknown): v is number => integer(v) && v > 0 && v <= 8640000000000000 - 28800000;
const hour72 = 72 * 3600000;
export function billingMonth(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) && Number(v.slice(0, 4)) >= 2000 && Number(v.slice(0, 4)) < 9999;
}
export function beijingBillingMonth(at: number) {
  if (!time(at)) throw Error('BILL_TIME_INVALID');
  return new Date(at + 28800000).toISOString().slice(0, 7);
}
export function billScheduledAt(month: string) {
  if (!billingMonth(month)) throw Error('MONTH_INVALID');
  const [year, m] = month.split('-').map(Number);
  return Date.UTC(year, m, 1, 0, 10) - 28800000;
}
export interface ErrandBillingPorts<T> extends AccountWriteControlStore<T> {
  readonly atomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly now: () => number;
  readonly hash: (text: string) => string;
  readonly readCommission: (tx: T, key: string) => Promise<unknown>;
  readonly readTrade: (tx: T, key: string) => Promise<unknown>;
  readonly readBinding: (tx: T, key: string, account: string) => Promise<unknown>;
  /** Complete authoritative local inventory. Unknown or truncated inventories must not be marked complete. */
  readonly inventory: (tx: T, account: string, month: string) => Promise<unknown>;
  readonly findBill: (tx: T, account: string, month: string) => Promise<unknown>;
  readonly readBill: (tx: T, key: string) => Promise<unknown>;
  readonly listBills: (tx: T, account: string) => Promise<unknown>;
  readonly listItems: (tx: T, bill: string) => Promise<unknown>;
  readonly readDue: (tx: T, item: string) => Promise<unknown>;
  readonly insert: (tx: T, collection: 'bills' | 'items' | 'dues', key: string, value: Row) => Promise<void>;
}
function complete(v: unknown): unknown[] {
  if (!row(v) || v.complete !== true || !Array.isArray(v.items)) throw Error('BILL_BATCH_INCOMPLETE');
  return v.items;
}
function equal(a: Row, b: unknown) {
  return row(b) && Object.entries(a).every(([k, v]) => JSON.stringify(b[k]) === JSON.stringify(v));
}
export function createErrandBilling<T>(p: ErrandBillingPorts<T>) {
  function key(parts: readonly string[]) {
    const digest = p.hash(JSON.stringify(['o2o.billing.v1', ...parts]));
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('BILL_KEY_INVALID');
    return digest;
  }
  function validBill(b: unknown, account: string, month?: string): b is Row {
    return row(b) && id(b._id) && b.debtorId === account && billingMonth(b.month) && (!month || b.month === month)
      && b._id === key(['bill', account, b.month]) && b.batchRef === b._id
      && integer(b.version) && b.version > 0 && fen(b.itemCount) && integer(b.grossFen)
      && fen(b.creditUsedFen) && fen(b.dueFen) && b.dueFen === Math.max(0, b.grossFen - b.creditUsedFen)
      && ['pending', 'partial', 'cleared', 'zero'].includes(String(b.state)) && time(b.issuedAt)
      && (b.dueFen === 0 ? b.state === 'zero' && b.dueAt == null : time(b.dueAt) && b.dueAt === b.issuedAt + hour72);
  }
  function summary(b: Row) {
    return { billId: b._id, state: b.state, itemCount: b.itemCount, dueFen: b.dueFen, issuedAt: b.issuedAt };
  }
  async function existing(tx: T, account: string, month: string) {
    const b = await p.findBill(tx, account, month);
    if (b === null) return null;
    if (!validBill(b, account, month) || !equal(b, await p.readBill(tx, b._id as string))) throw Error('BILL_KEY_CONFLICT');
    await lines(tx, b);
    return b;
  }
  async function lines(tx: T, b: Row) {
    const items = complete(await p.listItems(tx, b._id as string));
    if (items.length !== b.itemCount) throw Error('BILL_BATCH_INCOMPLETE');
    const seen = new Set<string>();
    const lineNumbers = new Set<number>();
    let gross = 0;
    const result = [];
    for (const item of items) {
      if (!row(item) || !id(item._id) || item.billId !== b._id || !integer(item.lineNo) || item.lineNo < 1
        || !row(item.source) || !['commission', 'adjustment'].includes(String(item.source.type)) || !id(item.source.id)
        || !integer(item.amountFen) || seen.has(item._id) || lineNumbers.has(item.lineNo)
        || item.lineNo > items.length || item._id !== key(['item', String(item.source.type), item.source.id])) throw Error('BILL_ITEM_INVALID');
      seen.add(item._id);
      lineNumbers.add(item.lineNo);
      gross += item.amountFen;
      if (!Number.isSafeInteger(gross)) throw Error('BILL_AMOUNT_INVALID');
      const d = await p.readDue(tx, item._id);
      if (item.amountFen > 0 && (!row(d) || d._id !== key(['due', item._id]) || d.itemId !== item._id || d.debtorId !== b.debtorId
        || !integer(d.version) || d.version < 1
        || d.originalFen !== item.amountFen || !fen(d.appliedFen) || !fen(d.creditFen)
        || d.appliedFen + d.creditFen > d.originalFen || !time(d.dueAt)
        || !['pending', 'paused', 'cleared', 'split'].includes(String(d.state)))) throw Error('BILL_DUE_INVALID');
      if (item.amountFen <= 0 && d !== null) throw Error('BILL_DUE_INVALID');
      result.push({ item, due: row(d) ? d : null });
    }
    if (gross !== b.grossFen) throw Error('BILL_AMOUNT_INVALID');
    return result.sort((a, b) => Number(a.item.lineNo) - Number(b.item.lineNo));
  }
  async function issue(account: string, month: string) {
    if (!id(account) || !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(async tx => {
      const old = await existing(tx, account, month);
      if (old) return summary(old);
      if (p.now() < billScheduledAt(month)) throw Error('BILL_NOT_SCHEDULED');
      const source = await p.inventory(tx, account, month);
      const ids = complete(source);
      // Corrections and credits require their own approved allocation authority.
      if (!row(source) || source.hasAdjustments !== false || source.hasCredits !== false) throw Error('BILL_ADJUSTMENT_MAPPING_REQUIRED');
      if (!ids.length || !ids.every(id) || new Set(ids).size !== ids.length) throw Error('BILL_BATCH_INCOMPLETE');
      const billId = key(['bill', account, month]);
      if (await p.readBill(tx, billId) !== null) throw Error('BILL_KEY_CONFLICT');
      const values: { id: string; trade: string; amount: number }[] = [];
      let gross = 0;
      for (const trade of [...ids].sort()) {
        const c = await p.readCommission(tx, trade);
        const t = await p.readTrade(tx, trade);
        const binding = await p.readBinding(tx, trade, account);
        if (!row(c) || c._id !== trade || c.tradeId !== trade || c.debtorId !== account || c.accountId !== account
          || !time(c.formedAt) || beijingBillingMonth(c.formedAt) !== month || c.month !== month
          || !id(c.policyId) || !id(c.termsId) || !isCnyFen(c.basisFen) || !fen(c.rateBps) || c.capFen !== null
          || !row(c.commissionTerms) || c.commissionTerms.rateBasisPoints !== c.rateBps || c.commissionTerms.capFen !== c.capFen
          || !fen(c.commissionFen) || calculateCommissionFen(c.basisFen, { rateBasisPoints: c.rateBps, capFen: null }) !== c.commissionFen
          || !row(t) || t._id !== trade || t.state !== 'ended' || t.applicantAccountId !== account
          || t.feeObjectionId != null || t.openObjectionId != null || t.pendingFeeId != null
          || t.termsId !== c.termsId || t.policyId !== c.policyId || !row(t.commissionTerms)
          || t.commissionTerms.rateBasisPoints !== c.rateBps || t.commissionTerms.capFen !== null
          || !time(t.endedAt) || !time(t.dueAt) || t.endedAt <= t.dueAt || c.formedAt < t.endedAt
          || !row(binding) || !row(binding.terms) || binding.terms.serviceFeeFen !== c.basisFen)
          throw Error('BILL_BATCH_INCOMPLETE');
        gross += c.commissionFen;
        if (!Number.isSafeInteger(gross)) throw Error('BILL_AMOUNT_INVALID');
        values.push({ id: key(['item', 'commission', trade]), trade, amount: c.commissionFen });
      }
      const at = p.now();
      if (!time(at) || at < billScheduledAt(month) || !time(at + hour72)) throw Error('BILL_TIME_INVALID');
      await claimAccountWriteControl(tx, account, p);
      const base = { createdAt: at, updatedAt: at, version: 1 };
      const bill = { ...base, _id: billId, debtorId: account, month, batchRef: billId, itemCount: values.length,
        grossFen: gross, creditUsedFen: 0, dueFen: gross, state: gross ? 'pending' : 'zero', issuedAt: at,
        ...(gross ? { dueAt: at + hour72 } : {}) };
      for (const [index, value] of values.entries()) {
        const item = { ...base, _id: value.id, billId, lineNo: index + 1, source: { type: 'commission', id: value.trade }, amountFen: value.amount };
        await p.insert(tx, 'items', value.id, item);
        if (value.amount > 0) {
          const dueId = key(['due', value.id]);
          await p.insert(tx, 'dues', dueId, { ...base, _id: dueId, itemId: value.id, debtorId: account,
            originalFen: value.amount, appliedFen: 0, creditFen: 0, dueAt: at + hour72, state: 'pending', reminderCount: 0 });
        }
      }
      await p.insert(tx, 'bills', billId, bill);
      const checked = await existing(tx, account, month);
      if (!checked || !equal(bill, checked)) throw Error('BILL_BATCH_INCOMPLETE');
      return summary(checked);
    });
  }
  async function lookup(account: string, month: string) {
    if (!id(account) || !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(async tx => { const bill = await existing(tx, account, month); return bill ? summary(bill) : null; });
  }
  function project(b: Row, details: Awaited<ReturnType<typeof lines>>) {
    let paid = 0, paused = 0, outstanding = 0;
    for (const { due } of details) {
      if (!due || due.state === 'split') continue;
      const rest = Number(due.originalFen) - Number(due.appliedFen) - Number(due.creditFen);
      paid += Number(due.appliedFen);
      outstanding += rest;
      if (due.state === 'paused') paused += rest;
    }
    return { billId: b._id, version: b.version, month: b.month, grossFen: b.grossFen, dueFen: b.dueFen,
      paidFen: paid, creditUsedFen: b.creditUsedFen, pausedFen: paused, outstandingFen: outstanding,
      payableFen: outstanding - paused, state: b.state, issuedAt: b.issuedAt, ...(b.dueAt ? { dueAt: b.dueAt } : {}) };
  }
  async function list(account: string, month?: string, state?: string) {
    if (month !== undefined && !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(async tx => {
      const bills = complete(await p.listBills(tx, account));
      const result = [];
      for (const b of bills) {
        if (!validBill(b, account)) throw Error('BILL_NOT_ISSUED');
        if ((month && b.month !== month) || (state && b.state !== state)) continue;
        const checked = await existing(tx, account, b.month as string);
        if (!checked || checked._id !== b._id) throw Error('BILL_KEY_CONFLICT');
        result.push(project(b, await lines(tx, b)));
      }
      return result.sort((a, b) => String(b.month).localeCompare(String(a.month)));
    });
  }
  async function detail(account: string, billId: string) {
    return p.atomic(async tx => {
      const b = await p.readBill(tx, billId);
      if (!validBill(b, account)) return null;
      const checked = await existing(tx, account, b.month as string);
      if (!checked || checked._id !== billId) return null;
      const details = await lines(tx, b);
      return { bill: project(b, details), items: details.map(({ item, due }) => ({
        itemId: item._id, lineNo: item.lineNo, source: item.source, amountFen: item.amountFen,
        dues: due ? [{ dueId: due._id, version: due.version, originalFen: due.originalFen, appliedFen: due.appliedFen,
          creditFen: due.creditFen, remainingFen: Number(due.originalFen) - Number(due.appliedFen) - Number(due.creditFen),
          dueAt: due.dueAt, state: due.state }] : [],
      })), credits: [] };
    });
  }
  return { issue, lookup, list, detail };
}
