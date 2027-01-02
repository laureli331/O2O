import { parseCommandEnvelope } from '../contracts/command';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { copyData } from '../contracts/repair-public-command';
import { canApproveCaseCredit, verifyCaseCredit } from './case-credit-evidence';
import { claimAccountWriteControl } from './claim-account-write-control';
import { beijingBillingMonth, billingMonth, type ErrandBillingPorts } from './errand-billing';
import type { ErrandPublicationPorts } from './errand-rating-publication';
import { supplementId as id, supplementRow as row, supplementSnapshot as matches, supplementTime as positive } from './repair-supplement';

const operation = 'credit.approved';
export const webCreditOperation = 'approveErrandCaseCredit';
export interface WebCreditSession<T> {
  /** Verify the server context and read the live session in this transaction. */
  readonly readVerifiedSession: (tx: T, context: unknown) => Promise<unknown>;
  readonly readAccount: (tx: T, accountId: string) => Promise<unknown>;
}
type Row = Record<string, unknown>;
type ApprovalPorts<T> = Pick<ErrandBillingPorts<T>, 'atomic' | 'now' | 'hash' | 'readAccountControl' | 'updateAccountControlIfCurrent'>
  & Pick<ErrandPublicationPorts<T>, 'readReviewer' | 'readReceipt' | 'createReceipt' | 'appendAudit'> & {
    readCase: (tx: T, key: string) => Promise<unknown>;
    readAccess: (tx: T, actor: string) => Promise<unknown>;
    checkedCommission: (tx: T, account: string, key: string) => Promise<Row>;
    readCommission: (tx: T, key: string) => Promise<unknown>;
    approvedAdjustments: (tx: T, account: string) => Promise<Row[]>;
    hasAdjustment: (tx: T, caseId: string) => Promise<boolean>;
    readApprovals: (tx: T, caseId: string) => Promise<Row[]>;
    insertAction: (tx: T, key: string, value: Row) => Promise<void>;
  };

function parse(input: unknown, expectedOperation: string) {
  const data = copyData(input);
  const query = parseOperationResultQuery(data);
  if (query) {
    if (query.payload.module !== 'admin' || query.payload.originalOperation !== expectedOperation) return null;
    return { requestId: query.requestId, caseId: query.objectId, key: query.payload.originalOperationKey, command: null };
  }
  const parsed = parseCommandEnvelope(data);
  if (!parsed.ok) return null;
  const { requestId, objectId, operationKey, expectedVersion, payload } = parsed.value;
  if (parsed.value.operation !== expectedOperation || !id(requestId) || !id(objectId) || !positive(expectedVersion)
    || !row(payload) || Object.keys(payload).some(k => !['commissionId', 'amountFen', 'reason'].includes(k))
    || !id(payload.commissionId) || !positive(payload.amountFen) || !id(payload.reason) || payload.reason.length > 1000) return null;
  return { requestId, caseId: objectId, key: operationKey, command: { expectedVersion,
    commissionId: payload.commissionId, amountFen: payload.amountFen, reason: payload.reason } };
}

async function webActor<T>(web: WebCreditSession<T>, tx: T, context: unknown, now: () => number) {
  const session = await web.readVerifiedSession(tx, context);
  if (!row(session) || session.channel !== 'admin-web' || session.state !== 'active'
    || !id(session.accountId) || !positive(session.expiresAt)) return null;
  const account = await web.readAccount(tx, session.accountId);
  if (!row(account) || account._id !== session.accountId || account.realm !== '后台'
    || account.state !== '正常' || account.closedAt != null || session.expiresAt <= now()) return null;
  return session.accountId;
}

/** Both entry points share the original operation, receipt scope and audit identity. */
export function createErrandCaseCreditApproval<T>(p: ApprovalPorts<T>, web?: WebCreditSession<T>) {
  return async (input: unknown, context: unknown) => {
    let request: ReturnType<typeof parse>;
    try { request = parse(input, web ? webCreditOperation : operation); } catch { return { status: 'invalid' } as const; }
    if (!request) return { status: 'invalid' } as const;
    const { requestId, caseId, key, command } = request;
    try {
      return await p.atomic(async tx => {
        const actorId = web ? await webActor(web, tx, context, p.now) : (await p.readReviewer(tx, context))?.id;
        if (!id(actorId)) return { status: web ? 'unauthenticated' : 'forbidden' } as const;
        const access = await p.readAccess(tx, actorId);
        const c = await p.readCase(tx, caseId);
        const at = p.now();
        if (!row(c) || c._id !== caseId || !row(c.target) || c.target.type !== 'commission' || !id(c.target.id)
          || !canApproveCaseCredit(access, actorId, c.target.id, at)) return { status: 'forbidden' } as const;
        const commissionId = c.target.id;
        if (command && command.commissionId !== commissionId) return { status: 'conflict' } as const;
        const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actorId, caseId]),
          operation, operationKey: key }, p.hash);
        if (!claim.ok) return { status: 'invalid' } as const;
        const receiptId = claim.documentId;
        const prior = await p.readReceipt(tx, receiptId);
        if (prior === null && !command) return { status: 'unknown', requestId } as const;
        const actionId = 'case_credit_' + p.hash(JSON.stringify(['o2o.case.credit.v1', caseId]));
        const approvals = await p.readApprovals(tx, caseId);
        const original = await p.readCommission(tx, commissionId);
        if (!row(original) || original._id !== commissionId || original.tradeId !== commissionId
          || !id(original.debtorId) || original.accountId !== original.debtorId) return { status: 'conflict' } as const;
        const ownerId = original.debtorId;
        const digest = (version: number, amount: number, reason: string) =>
          p.hash(JSON.stringify([version, commissionId, ownerId, amount, reason]));
        if (prior !== null) {
          const action = approvals[0];
          if (approvals.length !== 1 || !positive(action.createdAt) || !positive(action.amountFen)
            || !positive(action.caseVersion) || !id(action.reason) || !row(prior) || !id(prior.requestId)
            || !matches({ _id: actionId, actorId, ownerId, caseId, target: { type: 'commission', id: commissionId },
              receiptId, beforeState: 'closed', afterState: 'closed', version: 1 }, action)) return { status: 'conflict' } as const;
          const value = { actionId, caseId, commissionId, ownerId, amountFen: action.amountFen, approvedAt: action.createdAt };
          const expected = digest(action.caseVersion, action.amountFen, action.reason);
          if (!matches({ _id: receiptId, accountId: actorId, objectId: caseId, operation, digest: expected, value }, prior)
            || (command && digest(command.expectedVersion, command.amountFen, command.reason) !== expected))
            return { status: 'conflict' } as const;
          const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
          return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
        }
        if (!command) return { status: 'unknown', requestId } as const;
        if (c.version !== command.expectedVersion) return { status: 'stale' } as const;
        if (approvals.length || await p.hasAdjustment(tx, caseId)) return { status: 'conflict' } as const;
        const commission = await p.checkedCommission(tx, ownerId, commissionId);
        const adjustments = await p.approvedAdjustments(tx, ownerId);
        if (!billingMonth(beijingBillingMonth(at)) || !/^[a-f0-9]{64}$/.test(actionId.slice('case_credit_'.length)))
          return { status: 'invalid' } as const;
        const base = { createdAt: at, updatedAt: at, version: 1 };
        const action = { ...base, _id: actionId, caseId, caseVersion: command.expectedVersion, receiptId,
          action: operation, actorId, ownerId, target: { type: 'commission', id: commissionId },
          amountFen: command.amountFen, reason: command.reason, beforeState: 'closed', afterState: 'closed' };
        try {
          verifyCaseCredit(ownerId, { case: c, action, access, hasAdjustment: false }, commission, adjustments);
        } catch { return { status: 'invalid' } as const; }
        const value = { actionId, caseId, commissionId, ownerId, amountFen: command.amountFen, approvedAt: at };
        const receipt = { ...base, _id: receiptId, accountId: actorId, objectId: caseId, operation,
          digest: digest(command.expectedVersion, command.amountFen, command.reason), requestId, value };
        // Revocation, logout and account changes must advance this same control in their transaction.
        if (web && actorId !== ownerId) await claimAccountWriteControl(tx, actorId, p);
        await claimAccountWriteControl(tx, ownerId, p);
        await p.insertAction(tx, actionId, action);
        await p.createReceipt(tx, receiptId, receipt);
        await p.appendAudit(tx, { ...base, _id: 'case_credit_audit_' + receiptId, actorId, actorKind: '管理账号',
          target: { type: 'case', id: caseId }, requestId, operation,
          beforeState: 'closed', afterState: 'closed', result: 'succeeded' });
        const written = await p.readApprovals(tx, caseId);
        if (written.length !== 1 || !matches(action, written[0]) || !matches(receipt, await p.readReceipt(tx, receiptId)))
          throw Error('CASE_CREDIT_UNCONFIRMED');
        return { status: 'succeeded', requestId, value } as const;
      });
    } catch { return { status: 'unknown', requestId } as const; }
  };
}
