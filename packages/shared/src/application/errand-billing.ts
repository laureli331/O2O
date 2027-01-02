import { calculateCommissionFen } from '../contracts/commission-policy';
import { isCnyFen } from '../contracts/money';
import { planCreditAllocations } from './bill-credit-allocation';
import { verifyCaseCredit } from './case-credit-evidence';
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
  readonly readSettlement?: (tx: T, key: string) => Promise<unknown>;
  readonly readCredit?: (tx: T, key: string) => Promise<unknown>;
  readonly listBills: (tx: T, account: string) => Promise<unknown>;
  readonly listItems: (tx: T, bill: string) => Promise<unknown>;
  readonly listDues: (tx: T, item: string) => Promise<unknown>;
  readonly ledger: (tx: T, account: string) => Promise<unknown>;
  readonly update: (tx: T, collection: 'credits' | 'dues', key: string, value: Row) => Promise<void>;
  readonly insert: (tx: T, collection: 'bills' | 'items' | 'dues' | 'credits' | 'allocations' | 'settlements', key: string, value: Row) => Promise<void>;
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
      && fen(b.creditUsedFen) && fen(b.dueFen)
      && (b.positiveFen === undefined ? b.dueFen === Math.max(0, b.grossFen - b.creditUsedFen)
        : fen(b.positiveFen) && fen(b.currentCreditUsedFen) && fen(b.creditToEarlierFen) && fen(b.creditCarryFen)
          && b.dueFen === b.positiveFen - b.creditUsedFen - b.currentCreditUsedFen)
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
  async function outcome(tx: T, account: string, month: string) {
    const bill = await existing(tx, account, month);
    const settlementId = key(['settlement', account, month]);
    const receipt = p.readSettlement ? await p.readSettlement(tx, settlementId) : null;
    if (receipt === null) return bill ? summary(bill) : null;
    if (bill || !row(receipt) || receipt._id !== settlementId || receipt.ownerId !== account
      || receipt.month !== month || receipt.state !== 'credit-only' || !time(receipt.settledAt)
      || receipt.settledAt < billScheduledAt(month) || !fen(receipt.appliedFen)
      || !Array.isArray(receipt.creditIds) || !receipt.creditIds.every(id)
      || !Array.isArray(receipt.allocationIds) || !receipt.allocationIds.every(id)
      || new Set(receipt.creditIds).size !== receipt.creditIds.length
      || new Set(receipt.allocationIds).size !== receipt.allocationIds.length
      || (receipt.appliedFen === 0) !== (receipt.allocationIds.length === 0)
      || (!receipt.creditIds.length && !receipt.allocationIds.length))
      throw Error('BILL_KEY_CONFLICT');
    return { settlementId, month, state: receipt.state, settledAt: receipt.settledAt,
      appliedFen: receipt.appliedFen, creditIds: receipt.creditIds, allocationIds: receipt.allocationIds };
  }
  async function lines(tx: T, b: Row) {
    const items = complete(await p.listItems(tx, b._id as string));
    if (items.length !== b.itemCount) throw Error('BILL_BATCH_INCOMPLETE');
    const seen = new Set<string>();
    const lineNumbers = new Set<number>();
    let gross = 0, positive = 0, negative = 0;
    const result = [];
    for (const item of items) {
      if (!row(item) || !id(item._id) || item.billId !== b._id || !integer(item.lineNo) || item.lineNo < 1
        || !row(item.source) || !['commission', 'adjustment'].includes(String(item.source.type)) || !id(item.source.id)
        || !integer(item.amountFen) || seen.has(item._id) || lineNumbers.has(item.lineNo)
        || item.lineNo > items.length || item._id !== key(['item', String(item.source.type), item.source.id])) throw Error('BILL_ITEM_INVALID');
      seen.add(item._id);
      lineNumbers.add(item.lineNo);
      gross += item.amountFen;
      positive += Math.max(0, item.amountFen);
      negative += Math.max(0, -item.amountFen);
      if (!Number.isSafeInteger(gross) || !Number.isSafeInteger(positive)) throw Error('BILL_AMOUNT_INVALID');
      const dues = complete(await p.listDues(tx, item._id));
      if (item.amountFen <= 0 && dues.length) throw Error('BILL_DUE_INVALID');
      if (item.amountFen > 0) {
        const byId = new Map<string, Row>();
        for (const d of dues) {
          if (!row(d) || !id(d._id) || byId.has(d._id) || d.itemId !== item._id || d.billId !== b._id
            || d.debtorId !== b.debtorId || !integer(d.version) || d.version < 1 || !fen(d.originalFen)
            || !fen(d.appliedFen) || !fen(d.creditFen) || d.appliedFen + d.creditFen > d.originalFen || !time(d.dueAt)
            || !['pending', 'paused', 'cleared', 'split'].includes(String(d.state))
            || (d.state === 'cleared' && d.appliedFen + d.creditFen !== d.originalFen)
            || (d.state === 'split' && (d.appliedFen !== 0 || d.creditFen !== 0))) throw Error('BILL_DUE_INVALID');
          byId.set(d._id, d);
        }
        const root = byId.get(key(['due', item._id]));
        if (!root || root.parentId != null || root.originalFen !== item.amountFen) throw Error('BILL_DUE_INVALID');
        for (const d of byId.values()) {
          if (d !== root) {
            const visited = new Set<string>();
            let cursor: Row | undefined = d;
            while (cursor && cursor !== root) {
              if (!id(cursor._id) || visited.has(cursor._id) || !id(cursor.parentId)) throw Error('BILL_DUE_INVALID');
              visited.add(cursor._id);
              cursor = byId.get(cursor.parentId);
              if (!cursor || cursor.state !== 'split') throw Error('BILL_DUE_INVALID');
            }
            if (!cursor) throw Error('BILL_DUE_INVALID');
          }
          const children = [...byId.values()].filter(child => child.parentId === d._id);
          if (d.state === 'split' && (!children.length || children.reduce((n, child) => n + Number(child.originalFen), 0) !== d.originalFen))
            throw Error('BILL_DUE_INVALID');
          if (d.state !== 'split' && children.length) throw Error('BILL_DUE_INVALID');
        }
      }
      result.push({ item, dues: dues as Row[] });
    }
    if (gross !== b.grossFen || (b.positiveFen !== undefined && (positive !== b.positiveFen
      || negative !== Number(b.currentCreditUsedFen) + Number(b.creditToEarlierFen) + Number(b.creditCarryFen))))
      throw Error('BILL_AMOUNT_INVALID');
    return result.sort((a, b) => Number(a.item.lineNo) - Number(b.item.lineNo));
  }
  async function checkedCommission(tx: T, account: string, trade: string) {
      const c = await p.readCommission(tx, trade);
      const t = await p.readTrade(tx, trade);
      const binding = await p.readBinding(tx, trade, account);
      if (!row(c) || c._id !== trade || c.tradeId !== trade || c.debtorId !== account || c.accountId !== account
        || !time(c.formedAt) || beijingBillingMonth(c.formedAt) !== c.month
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
      return c;
    }
  async function creditInventory(tx: T, account: string, month: string, replay: boolean) {
    const ledger = await p.ledger(tx, account);
    if (!row(ledger) || ledger.complete !== true || !Array.isArray(ledger.credits)
      || !Array.isArray(ledger.dues) || !Array.isArray(ledger.allocations) || !Array.isArray(ledger.approvedAdjustments)
      || !Array.isArray(ledger.bills))
      throw Error('BILL_BATCH_INCOMPLETE');
    const credits: Row[] = [];
    const newCredits: Row[] = [];
    const caseCredits = new Map<string, Row>();
    const proofs = ledger.caseApprovals === undefined ? [] : ledger.caseApprovals;
    if (!Array.isArray(proofs)) throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
    for (const proof of proofs) {
      if (!row(proof) || !row(proof.action) || !row(proof.action.target) || !id(proof.action.target.id)
        || !time(proof.action.createdAt) || !p.readCredit) throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
      if (beijingBillingMonth(proof.action.createdAt) > month) continue;
      const commission = await checkedCommission(tx, account, proof.action.target.id);
      const approved = verifyCaseCredit(account, proof, commission, ledger.approvedAdjustments);
      const creditId = key(['credit', 'case', approved.caseId]);
      if (caseCredits.has(creditId)) throw Error('BILL_CREDIT_INVALID');
      const expected = { _id: creditId, ownerId: account, source: { type: 'case', id: approved.caseId },
        amountFen: approved.amountFen, approvedAt: approved.approvedAt };
      caseCredits.set(creditId, expected);
      const prior = await p.readCredit(tx, creditId);
      if (prior === null) {
        if (replay || beijingBillingMonth(approved.approvedAt) !== month) throw Error('BILL_CREDIT_INVALID');
        newCredits.push({ ...expected, usedFen: 0, state: 'approved' });
      } else if (!equal(expected, prior) || !ledger.credits.some(c => row(c) && c._id === creditId && equal(c, prior)))
        throw Error('BILL_CREDIT_INVALID');
    }
    for (const c of ledger.credits) {
      if (!row(c) || !row(c.source) || !id(c.source.id) || !id(c._id)) throw Error('BILL_CREDIT_INVALID');
      if (c.source.type === 'case') {
        if (!time(c.approvedAt)) throw Error('BILL_CREDIT_INVALID');
        if (beijingBillingMonth(c.approvedAt) > month) {
          if (!replay && c.usedFen !== 0) throw Error('BILL_CREDIT_INVALID');
          continue;
        }
        const expected = caseCredits.get(c._id);
        if (!expected || !equal(expected, c)) throw Error('BILL_CREDIT_INVALID');
        credits.push({ ...c });
      }
    }
    return { ledger: { bills: ledger.bills, dues: ledger.dues, credits: ledger.credits,
      allocations: ledger.allocations, approvedAdjustments: ledger.approvedAdjustments }, credits, newCredits };
  }
  async function issue(account: string, month: string) {
    if (!id(account) || !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(async tx => {
      const old = await outcome(tx, account, month);
      if (old) {
        if (p.readCredit) await creditInventory(tx, account, month, true);
        return old;
      }
      if (p.now() < billScheduledAt(month)) throw Error('BILL_NOT_SCHEDULED');
      const source = await p.inventory(tx, account, month);
      const ids = complete(source);
      if (!row(source) || !Array.isArray(source.adjustments)) throw Error('BILL_BATCH_INCOMPLETE');
      const adjustments = source.adjustments;
      if (!ids.every(id) || new Set(ids).size !== ids.length) throw Error('BILL_BATCH_INCOMPLETE');
      const billId = key(['bill', account, month]);
      if (await p.readBill(tx, billId) !== null) throw Error('BILL_KEY_CONFLICT');
      const values: { id: string; source: { type: string; id: string }; amount: number }[] = [];
      let gross = 0, positive = 0;
      function add(type: string, sourceId: string, amount: number) {
        gross += amount; positive += Math.max(0, amount);
        if (!Number.isSafeInteger(gross) || !Number.isSafeInteger(positive)) throw Error('BILL_AMOUNT_INVALID');
        values.push({ id: key(['item', type, sourceId]), source: { type, id: sourceId }, amount });
      }
      for (const trade of [...ids].sort()) {
        const c = await checkedCommission(tx, account, trade);
        if (c.month !== month) throw Error('BILL_BATCH_INCOMPLETE');
        add('commission', trade, Number(c.commissionFen));
      }
      const seenAdjustments = new Set<string>();
      for (const a of adjustments) {
        if (!row(a) || !id(a._id) || seenAdjustments.has(a._id) || !id(a.commissionId)
          || a.state !== 'approved' || a.month !== month || !integer(a.deltaFen)) throw Error('BILL_ADJUSTMENT_INVALID');
        await checkedCommission(tx, account, a.commissionId);
        seenAdjustments.add(a._id);
        add('adjustment', a._id, a.deltaFen);
      }
      const { ledger, credits, newCredits } = await creditInventory(tx, account, month, false);
      const publishedNegative = new Set<string>();
      for (const b of ledger.bills) {
        if (!validBill(b, account)) throw Error('BILL_NOT_ISSUED');
        const checked = await existing(tx, account, b.month as string);
        if (!checked || checked._id !== b._id) throw Error('BILL_KEY_CONFLICT');
        for (const { item } of await lines(tx, b)) if (Number(item.amountFen) < 0 && row(item.source)
          && item.source.type === 'adjustment' && id(item.source.id)) publishedNegative.add(item.source.id);
      }
      for (const c of ledger.credits) {
        if (!row(c) || !row(c.source) || !id(c.source.id) || !id(c._id)) throw Error('BILL_CREDIT_INVALID');
        if (c.source.type === 'case') continue;
        if (c.source.type !== 'adjustment'
          || c._id !== key(['credit', c.source.id])) throw Error('BILL_CREDIT_INVALID');
        const sourceId = c.source.id;
        if (!seenAdjustments.has(sourceId) && !publishedNegative.has(sourceId)) throw Error('BILL_CREDIT_INVALID');
        const approved = ledger.approvedAdjustments.find(a => row(a) && a._id === sourceId);
        if (!row(approved) || approved.state !== 'approved' || !integer(approved.deltaFen) || approved.deltaFen >= 0
          || c.amountFen !== -approved.deltaFen || c.ownerId !== account || c.approvedAt !== approved.approvedAt)
          throw Error('BILL_CREDIT_INVALID');
        credits.push({ ...c });
      }
      credits.push(...newCredits);
      for (const a of adjustments) {
        if (!row(a) || !id(a._id) || !integer(a.deltaFen) || a.deltaFen >= 0) continue;
        const creditId = key(['credit', a._id]);
        const prior = credits.find(c => c._id === creditId);
        if (prior) {
          if (prior.usedFen !== 0) throw Error('BILL_CREDIT_INVALID');
        } else {
          const credit = { _id: creditId, ownerId: account, source: { type: 'adjustment', id: a._id },
            amountFen: -a.deltaFen, usedFen: 0, approvedAt: a.approvedAt, state: 'approved' };
          credits.push(credit); newCredits.push(credit);
        }
      }
      for (const sourceId of publishedNegative) if (!credits.some(c => row(c.source) && c.source.type === 'adjustment' && c.source.id === sourceId))
        throw Error('BILL_CREDIT_INVALID');
      const creditUsage = new Map<string, number>(), dueUsage = new Map<string, number>();
      const allocationKeys = new Set<string>();
      const knownCreditIds = new Set(credits.map(c => String(c._id)));
      const knownDueIds = new Set(ledger.dues.filter(row).map(d => String(d._id)));
      for (const a of ledger.allocations) {
        if (!row(a) || !id(a._id) || allocationKeys.has(a._id) || !row(a.source) || !id(a.source.id)
          || !['credit','payment'].includes(String(a.source.type)) || !id(a.dueId) || !knownDueIds.has(a.dueId)
          || !fen(a.amountFen) || !a.amountFen)
          throw Error('BILL_ALLOCATION_INVALID');
        allocationKeys.add(a._id);
        if (a.source.type === 'credit') {
          if (!knownCreditIds.has(a.source.id) || !integer(a.seq) || a.seq < 1
            || a._id !== key(['allocation', 'credit', a.source.id, String(a.seq)])) throw Error('BILL_ALLOCATION_INVALID');
          creditUsage.set(a.source.id, (creditUsage.get(a.source.id) ?? 0) + a.amountFen);
          dueUsage.set(a.dueId, (dueUsage.get(a.dueId) ?? 0) + a.amountFen);
        }
      }
      for (const c of credits) if (!id(c._id) || c.usedFen !== (creditUsage.get(c._id) ?? 0)) throw Error('BILL_CREDIT_INVALID');
      for (const d of ledger.dues) if (!row(d) || !id(d._id) || d.creditFen !== (dueUsage.get(d._id) ?? 0)) throw Error('BILL_DUE_INVALID');
      const at = p.now();
      if (!time(at) || at < billScheduledAt(month) || !time(at + hour72)) throw Error('BILL_TIME_INVALID');
      await claimAccountWriteControl(tx, account, p);
      const base = { createdAt: at, updatedAt: at, version: 1 };
      const newDues: Row[] = values.filter(v => v.amount > 0).map(v => ({
        ...base, _id: key(['due', v.id]), itemId: v.id, billId, debtorId: account,
        originalFen: v.amount, appliedFen: 0, creditFen: 0, dueAt: at + hour72, state: 'pending', reminderCount: 0,
      }));
      const allDues = [...ledger.dues.map(d => row(d) ? { ...d } : d), ...newDues];
      const plans = planCreditAllocations(account, credits, allDues);
      if (!values.length && (!p.readSettlement || (!newCredits.length && !plans.length)))
        throw Error('BILL_BATCH_INCOMPLETE');
      const dueById = new Map<string, Row>();
      for (const d of allDues) if (row(d) && id(d._id)) dueById.set(d._id, d);
      const creditById = new Map(credits.map(c => [String(c._id), c]));
      const newDueIds = new Set(newDues.map(d => String(d._id)));
      const newCreditIds = new Set(newCredits.map(c => String(c._id)));
      const currentCreditIds = new Set(credits.filter(c => row(c.source) && c.source.type === 'adjustment'
        && seenAdjustments.has(String(c.source.id))).map(c => String(c._id)));
      const changedDues = new Set<string>(), changedCredits = new Set<string>();
      const sequence = new Map<string, number>();
      for (const a of ledger.allocations) if (row(a) && row(a.source) && a.source.type === 'credit' && id(a.source.id) && integer(a.seq))
        sequence.set(a.source.id, Math.max(sequence.get(a.source.id) ?? 0, a.seq));
      const allocationRows: Row[] = [];
      let creditUsedFen = 0, currentCreditUsedFen = 0, creditToEarlierFen = 0;
      for (const plan of plans) {
        const d = dueById.get(plan.dueId), c = creditById.get(plan.creditId);
        if (!d || !c || !id(d.billId)) throw Error('BILL_ALLOCATION_INVALID');
        const seq = (sequence.get(plan.creditId) ?? 0) + 1;
        sequence.set(plan.creditId, seq);
        const allocationId = key(['allocation', 'credit', plan.creditId, String(seq)]);
        allocationRows.push({ ...base, _id: allocationId, source: { type: 'credit', id: plan.creditId }, seq,
          dueId: plan.dueId, billId: d.billId, amountFen: plan.amountFen, appliedAt: at });
        d.creditFen = Number(d.creditFen) + plan.amountFen;
        if (Number(d.creditFen) + Number(d.appliedFen) === d.originalFen) d.state = 'cleared';
        c.usedFen = Number(c.usedFen) + plan.amountFen;
        if (c.usedFen === c.amountFen) c.state = 'used';
        changedDues.add(plan.dueId); changedCredits.add(plan.creditId);
        if (newDueIds.has(plan.dueId)) {
          if (currentCreditIds.has(plan.creditId)) currentCreditUsedFen += plan.amountFen;
          else creditUsedFen += plan.amountFen;
        } else if (currentCreditIds.has(plan.creditId)) creditToEarlierFen += plan.amountFen;
      }
      const creditCarryFen = credits.filter(c => currentCreditIds.has(String(c._id)))
        .reduce((n, c) => n + Number(c.amountFen) - Number(c.usedFen), 0);
      if (![creditUsedFen, currentCreditUsedFen, creditToEarlierFen, creditCarryFen].every(Number.isSafeInteger))
        throw Error('BILL_AMOUNT_INVALID');
      const dueFen = positive - creditUsedFen - currentCreditUsedFen;
      const bill = { ...base, _id: billId, debtorId: account, month, batchRef: billId, itemCount: values.length,
        grossFen: gross, positiveFen: positive, creditUsedFen, currentCreditUsedFen, creditToEarlierFen, creditCarryFen,
        dueFen, state: dueFen ? 'pending' : 'zero', issuedAt: at, ...(dueFen ? { dueAt: at + hour72 } : {}) };
      for (const [index, value] of values.entries()) {
        const item = { ...base, _id: value.id, billId, lineNo: index + 1, source: value.source, amountFen: value.amount };
        await p.insert(tx, 'items', value.id, item);
      }
      for (const d of newDues) await p.insert(tx, 'dues', String(d._id), dueById.get(String(d._id))!);
      for (const c of newCredits) await p.insert(tx, 'credits', String(c._id), { ...base, ...c });
      for (const id of changedDues) if (!newDueIds.has(id)) {
        const d = dueById.get(id)!;
        await p.update(tx, 'dues', id, { creditFen: d.creditFen, state: d.state, version: Number(d.version) + 1, updatedAt: at });
      }
      for (const id of changedCredits) if (!newCreditIds.has(id)) {
        const c = creditById.get(id)!;
        await p.update(tx, 'credits', id, { usedFen: c.usedFen, state: c.state, version: Number(c.version) + 1, updatedAt: at });
      }
      for (const a of allocationRows) await p.insert(tx, 'allocations', String(a._id), a);
      if (!values.length) {
        if (!p.readSettlement) throw Error('BILL_BATCH_INCOMPLETE');
        const settlementId = key(['settlement', account, month]);
        const appliedFen = plans.reduce((total, plan) => total + plan.amountFen, 0);
        if (!fen(appliedFen)) throw Error('BILL_AMOUNT_INVALID');
        const receipt = { ...base, _id: settlementId, ownerId: account, month, state: 'credit-only', settledAt: at,
          appliedFen, creditIds: [...newCreditIds], allocationIds: allocationRows.map(a => a._id) };
        await p.insert(tx, 'settlements', settlementId, receipt);
        const checked = await outcome(tx, account, month);
        if (!checked || !equal(receipt, await p.readSettlement(tx, settlementId))) throw Error('BILL_BATCH_INCOMPLETE');
        return checked;
      }
      await p.insert(tx, 'bills', billId, bill);
      const checked = await existing(tx, account, month);
      if (!checked || !equal(bill, checked)) throw Error('BILL_BATCH_INCOMPLETE');
      return summary(checked);
    });
  }
  async function lookup(account: string, month: string) {
    if (!id(account) || !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(tx => outcome(tx, account, month));
  }
  function project(b: Row, details: Awaited<ReturnType<typeof lines>>) {
    let paid = 0, paused = 0, outstanding = 0;
    for (const { dues } of details) for (const due of dues) {
      if (due.state === 'split') continue;
      const rest = Number(due.originalFen) - Number(due.appliedFen) - Number(due.creditFen);
      paid += Number(due.appliedFen);
      outstanding += rest;
      if (due.state === 'paused') paused += rest;
    }
    const state = b.dueFen === 0 ? 'zero' : outstanding === 0 ? 'cleared' : outstanding < Number(b.dueFen) ? 'partial' : 'pending';
    return { billId: b._id, version: b.version, month: b.month, grossFen: b.grossFen, dueFen: b.dueFen,
      positiveFen: b.positiveFen ?? b.grossFen, currentCreditUsedFen: b.currentCreditUsedFen ?? 0,
      creditToEarlierFen: b.creditToEarlierFen ?? 0, creditCarryFen: b.creditCarryFen ?? 0,
      paidFen: paid, creditUsedFen: b.creditUsedFen, pausedFen: paused, outstandingFen: outstanding,
      payableFen: outstanding - paused, state, issuedAt: b.issuedAt, ...(b.dueAt ? { dueAt: b.dueAt } : {}) };
  }
  async function list(account: string, month?: string, state?: string) {
    if (month !== undefined && !billingMonth(month)) throw Error('MONTH_INVALID');
    return p.atomic(async tx => {
      const bills = complete(await p.listBills(tx, account));
      const result = [];
      for (const b of bills) {
        if (!validBill(b, account)) throw Error('BILL_NOT_ISSUED');
        if (month && b.month !== month) continue;
        const checked = await existing(tx, account, b.month as string);
        if (!checked || checked._id !== b._id) throw Error('BILL_KEY_CONFLICT');
        const projection = project(b, await lines(tx, b));
        if (!state || projection.state === state) result.push(projection);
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
      const ledger = await p.ledger(tx, account);
      if (!row(ledger) || ledger.complete !== true || !Array.isArray(ledger.credits) || !Array.isArray(ledger.allocations))
        throw Error('BILL_BATCH_INCOMPLETE');
      const adjustmentIds = new Set(details.filter(({ item }) => row(item.source) && item.source.type === 'adjustment')
        .map(({ item }) => String((item.source as Row).id)));
      const appliedCreditIds = new Set(ledger.allocations.flatMap(a => row(a) && a.billId === billId
        && row(a.source) && a.source.type === 'credit' && id(a.source.id) ? [a.source.id] : []));
      const relatedCredits = ledger.credits.filter(c => row(c) && c.ownerId === account && row(c.source)
        && ((c.source.type === 'adjustment' && adjustmentIds.has(String(c.source.id)))
          || (['adjustment', 'case'].includes(String(c.source.type)) && appliedCreditIds.has(String(c._id)))));
      const creditIds = new Set(relatedCredits.map(c => String(c._id)));
      const allocations = ledger.allocations.filter(a => row(a) && (a.billId === billId
        || (row(a.source) && a.source.type === 'credit' && creditIds.has(String(a.source.id)))));
      return { bill: project(b, details), items: details.map(({ item, dues }) => ({
        itemId: item._id, lineNo: item.lineNo, source: item.source, amountFen: item.amountFen,
        dues: dues.map(due => ({ dueId: due._id, version: due.version, originalFen: due.originalFen, appliedFen: due.appliedFen,
          creditFen: due.creditFen, remainingFen: Number(due.originalFen) - Number(due.appliedFen) - Number(due.creditFen),
          dueAt: due.dueAt, state: due.state })),
      })), credits: relatedCredits.map(c => ({ creditId: c._id, source: c.source, amountFen: c.amountFen,
        usedFen: c.usedFen, remainingFen: Number(c.amountFen) - Number(c.usedFen), state: c.state })),
      allocations: allocations.map(a => ({ allocationId: a._id, source: a.source, dueId: a.dueId, billId: a.billId,
        amountFen: a.amountFen, appliedAt: a.appliedAt })) };
    });
  }
  return { issue, lookup, list, detail, checkedCommission };
}
