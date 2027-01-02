import { beijingBillingMonth, billingMonth, createErrandBilling, type ErrandBillingPorts } from '../../../../packages/shared/src/application/errand-billing';
import { createAccountCursor, readAccountRowIds } from './notification-inbox-cloudbase';
import { readCloudBaseTransactionDocument } from './private-address-book-cloudbase-transaction-document-reader';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { verifyCommissionAdjustments } from '../../../../packages/shared/src/application/commission-adjustment-evidence';
import { createErrandCaseCreditApproval, type WebCreditSession } from '../../../../packages/shared/src/application/errand-case-credit-approval';
import type { ErrandPublicationPorts } from '../../../../packages/shared/src/application/errand-rating-publication';
import type { SelectionTransaction } from './request-selection-cloudbase-submit';
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

export interface LocalBillingMapping {
  readonly bills: string; readonly items: string; readonly dues: string;
  readonly adjustments: string; readonly credits: string;
  readonly allocations: string; readonly cases: string; readonly caseActions: string; readonly adminAccess: string;
  readonly settlements: string;
  readonly pageSize: number; readonly scanLimit: number; readonly cursorKey: string;
}

export function createLocalErrandBilling(p: {
  readonly mapping: LocalBillingMapping;
  readonly commissions: string;
  readonly atomic: ErrandBillingPorts<SelectionTransaction>['atomic'];
  readonly controls: Pick<ErrandBillingPorts<SelectionTransaction>, 'readAccountControl' | 'updateAccountControlIfCurrent'>;
  readonly readTrade: ErrandBillingPorts<SelectionTransaction>['readTrade'];
  readonly readBinding: ErrandBillingPorts<SelectionTransaction>['readBinding'];
  readonly now: () => number;
  readonly hash: (text: string) => string;
  readonly admin?: Pick<ErrandPublicationPorts<SelectionTransaction>, 'readReviewer' | 'readReceipt' | 'createReceipt' | 'appendAudit'>
    & { readonly web?: WebCreditSession<SelectionTransaction> };
}) {
  const c = p.mapping;
  const names = [c.bills, c.items, c.dues, c.adjustments, c.credits, c.allocations, c.cases, c.caseActions, c.adminAccess, c.settlements, p.commissions];
  if (names.some(n => typeof n !== 'string' || !/^[A-Za-z0-9_]+$/.test(n)) || new Set(names).size !== names.length
    || !Number.isSafeInteger(c.pageSize) || c.pageSize < 1 || !Number.isSafeInteger(c.scanLimit)
    || c.scanLimit < c.pageSize || Buffer.byteLength(c.cursorKey) < 32) throw Error('BILL_MAPPING_INVALID');
  const codec = createAccountCursor(c.cursorKey);
  const read = readCloudBaseTransactionDocument;
  async function rows(tx: SelectionTransaction, collection: string, field: string, owner: string) {
    const result: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (let offset = 0; offset <= c.scanLimit; offset += c.pageSize) {
      const limit = Math.min(c.pageSize, c.scanLimit + 1 - offset);
      const ids = await readAccountRowIds(tx, collection, field, owner, offset, limit);
      for (const key of ids) {
        if (seen.has(key)) throw Error('BILL_QUERY_CONFLICT');
        seen.add(key);
        const value = await read(tx, collection, key);
        if (typeof value !== 'object' || value === null || Array.isArray(value) || value._id !== key || value[field] !== owner)
          throw Error('BILL_QUERY_CONFLICT');
        result.push(value);
      }
      if (result.length > c.scanLimit) throw Error('BILL_BATCH_INCOMPLETE');
      if (ids.length < limit) return result;
      if (offset + limit >= c.scanLimit + 1) throw Error('BILL_BATCH_INCOMPLETE');
    }
    throw Error('BILL_BATCH_INCOMPLETE');
  }
  async function unique(tx: SelectionTransaction, collection: string, field: string, owner: string) {
    const values = await rows(tx, collection, field, owner);
    if (values.length > 1) throw Error('BILL_KEY_CONFLICT');
    return values[0] ?? null;
  }
  async function approvedAdjustments(tx: SelectionTransaction, account: string) {
    const result: Record<string, unknown>[] = [];
    for (const commission of await rows(tx, p.commissions, 'debtorId', account)) {
      if (typeof commission._id !== 'string') throw Error('BILL_SOURCE_INVALID');
      const adjustments = await rows(tx, c.adjustments, 'commissionId', commission._id);
      const proofs = new Map<string, unknown>();
      for (const a of adjustments) {
        if (a.state !== 'approved') continue;
        if (typeof a.caseId !== 'string' || typeof a.approvedAt !== 'number' || !billingMonth(a.month)
          || beijingBillingMonth(a.approvedAt) !== a.month || a.approvedAt < Number(commission.formedAt))
          throw Error('BILL_ADJUSTMENT_INVALID');
        const caseRow = await read(tx, c.cases, a.caseId);
        const actions = (await rows(tx, c.caseActions, 'caseId', a.caseId))
          .filter(v => v.action === 'commission.approved' && v.createdAt === a.approvedAt);
        if (actions.length !== 1 || typeof actions[0].actorId !== 'string') throw Error('BILL_ADJUSTMENT_PROOF_REQUIRED');
        const access = await unique(tx, c.adminAccess, 'accountId', actions[0].actorId);
        proofs.set(a.caseId, { case: caseRow, action: actions[0], access });
      }
      result.push(...verifyCommissionAdjustments(commission, adjustments, proofs));
    }
    return result;
  }
  const readApprovals = async (tx: SelectionTransaction, caseId: string) =>
    (await rows(tx, c.caseActions, 'caseId', caseId)).filter(a => a.action === 'credit.approved');
  const hasAdjustment = async (tx: SelectionTransaction, caseId: string) =>
    (await rows(tx, c.adjustments, 'caseId', caseId)).length > 0;
  const readAccess = (tx: SelectionTransaction, actorId: string) => unique(tx, c.adminAccess, 'accountId', actorId);
  async function caseApprovals(tx: SelectionTransaction, account: string) {
    const proofs = [];
    for (const action of await rows(tx, c.caseActions, 'ownerId', account)) {
      if (action.action !== 'credit.approved') continue;
      if (typeof action.caseId !== 'string' || !action.caseId || typeof action.actorId !== 'string' || !action.actorId)
        throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
      if ((await readApprovals(tx, action.caseId)).length !== 1)
        throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
      proofs.push({ action, case: await read(tx, c.cases, action.caseId),
        access: await readAccess(tx, action.actorId), hasAdjustment: await hasAdjustment(tx, action.caseId) });
    }
    return proofs;
  }
  const readCommission = (tx: SelectionTransaction, key: string) => read(tx, p.commissions, key);
  const service = createErrandBilling<SelectionTransaction>({
    ...p.controls, atomic: p.atomic, now: p.now, hash: p.hash, readTrade: p.readTrade, readBinding: p.readBinding,
    readCommission,
    readBill: (tx, key) => read(tx, c.bills, key),
    readSettlement: (tx, key) => read(tx, c.settlements, key),
    readCredit: (tx, key) => read(tx, c.credits, key),
    async findBill(tx, account, month) {
      const matches = (await rows(tx, c.bills, 'debtorId', account)).filter(b => b.month === month);
      if (matches.length > 1) throw Error('BILL_KEY_CONFLICT');
      return matches[0] ?? null;
    },
    async inventory(tx, account, month) {
      const commissions = await rows(tx, p.commissions, 'debtorId', account);
      const items: string[] = [];
      for (const commission of commissions) {
        if (typeof commission._id !== 'string' || typeof commission.formedAt !== 'number'
          || !billingMonth(commission.month) || beijingBillingMonth(commission.formedAt) !== commission.month) throw Error('BILL_SOURCE_INVALID');
        if (commission.month !== month) continue;
        const trade = await p.readTrade(tx, commission._id);
        if (!record(trade)) throw Error('BILL_SOURCE_INVALID');
        if (trade.state === 'cancelled' || trade.feeObjectionId != null || trade.openObjectionId != null || trade.pendingFeeId != null) continue;
        items.push(commission._id);
      }
      const adjustments = (await approvedAdjustments(tx, account)).filter(a => a.month === month);
      return { complete: true, items, adjustments };
    },
    async ledger(tx, account) {
      const bills = await rows(tx, c.bills, 'debtorId', account);
      const dues = await rows(tx, c.dues, 'debtorId', account);
      const allocations: Record<string, unknown>[] = [];
      for (const b of bills) {
        const found = await rows(tx, c.allocations, 'billId', String(b._id));
        allocations.push(...found);
      }
      const billIds = new Set(bills.map(b => b._id));
      for (const d of dues) {
        if (!billIds.has(d.billId) || typeof d.itemId !== 'string') throw Error('BILL_DUE_INVALID');
        const item = await read(tx, c.items, d.itemId);
        if (!record(item) || item.billId !== d.billId || (d.parentId == null && item.amountFen !== d.originalFen)) throw Error('BILL_DUE_INVALID');
      }
      const dueMap = new Map(dues.map(d => [d._id, d]));
      if (allocations.some(a => !dueMap.has(a.dueId) || dueMap.get(a.dueId)?.billId !== a.billId))
        throw Error('BILL_ALLOCATION_INVALID');
      return { complete: true, bills, dues, allocations, credits: await rows(tx, c.credits, 'ownerId', account),
        approvedAdjustments: await approvedAdjustments(tx, account), caseApprovals: await caseApprovals(tx, account) };
    },
    listBills: async (tx, account) => ({ complete: true, items: await rows(tx, c.bills, 'debtorId', account) }),
    listItems: async (tx, bill) => ({ complete: true, items: await rows(tx, c.items, 'billId', bill) }),
    listDues: async (tx, item) => ({ complete: true, items: await rows(tx, c.dues, 'itemId', item) }),
    async insert(tx, collection, key, value) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(c[collection]).add({ ...value, _id: key }), 'transaction');
      if (receipt.documentId !== key) throw Error('BILL_WRITE_UNCONFIRMED');
    },
    async update(tx, collection, key, value) {
      const receipt: unknown = await tx.collection(c[collection]).doc(key).update(value);
      if (!record(receipt) || receipt.updated !== 1 || receipt.code) throw Error('BILL_WRITE_UNCONFIRMED');
    },
  });
  const approval = p.admin && {
    ...p.admin, ...p.controls, atomic: p.atomic, now: p.now, hash: p.hash,
    readCase: (tx: SelectionTransaction, key: string) => read(tx, c.cases, key), readAccess, readApprovals, hasAdjustment,
    readCommission, checkedCommission: service.checkedCommission, approvedAdjustments,
    async insertAction(tx: SelectionTransaction, key: string, value: Record<string, unknown>) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(c.caseActions).add(value), 'transaction');
      if (receipt.documentId !== key) throw Error('BILL_WRITE_UNCONFIRMED');
    },
  };
  const approveCaseCredit = approval && createErrandCaseCreditApproval(approval);
  const approveWebCaseCredit = approval?.web && createErrandCaseCreditApproval(approval, approval.web);
  return { issue: service.issue, lookup: service.lookup, list: service.list, detail: service.detail,
    approveCaseCredit, approveWebCaseCredit, codec, pageSize: c.pageSize };
}
