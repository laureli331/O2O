import { parseRepairFeeRequest } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import type { CommandResult } from '../contracts/result';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';

type Row = Record<string, unknown>;
type Decide = Extract<NonNullable<ReturnType<typeof parseRepairFeeRequest>>, { operation: 'decide' }>;
const stateLabel: Readonly<Record<string, string>> = {
  pending: '待确认', effective: '已生效', superseded: '已替换', rejected: '拒绝', withdrawn: '撤回',
  expired: '超时', closed: '因交易取消关闭',
};
export interface RepairFeePorts<T> {
  readonly readStage: (tx: T, id: string) => Promise<unknown>;
  readonly readFee: (tx: T, id: string) => Promise<unknown>;
  readonly listFeeVersions: (tx: T, stageId: string, beforeRevision?: number) => Promise<unknown>;
  /** Opaque cursors must be authenticated or stored with both the account and stage scope. */
  readonly encodeCursor: (accountId: string, stageId: string, beforeRevision: number) => string;
  readonly decodeCursor: (accountId: string, stageId: string, cursor: string) => unknown;
  readonly mayReadProof: (tx: T, accountId: string, tradeId: string, feeId: string, proofId: string) => Promise<boolean>;
  readonly readDecisionFacts: (tx: T, tradeId: string, feeId: string) => Promise<unknown>;
  /** Applies the exact independent decision and updates the stage and settlement in this transaction. */
  readonly applyDecision: (tx: T, input: { tradeId: string; tradeVersion: number; stageId: string; feeId: string;
    feeVersion: number; actor: string; decision: Decide['decision']; reason?: string; at: number; requestId: string }) => Promise<unknown>;
  readonly readSettlement: (tx: T, tradeId: string) => Promise<unknown>;
}
interface Ports<T> extends RepairFeePorts<T>, AccountWriteControlStore<T> {
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly notify: (tx: T, evidence: { tradeId: string; objectId: string; round: number; receiptId: string; feeId: string;
    recipientId: string; state: '已生效' | '拒绝'; version: number; at: number; requestId: string }) => Promise<void>;
  readonly nowMilliseconds: () => number;
  readonly sha256: IdempotencySha256Utf8Hex;
}
function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function amount(v: unknown) { return v === undefined || isCnyFen(v); }
function text(v: unknown, limit: number): v is string { return id(v) && Array.from(v).length <= limit; }

function settlementProjection(value: unknown) {
  if (!row(value) || (value.state !== '待定' && value.state !== '待确认' && value.state !== '补费中'
    && value.state !== '异议中' && value.state !== '可计佣') || !amount(value.serviceFen) || !amount(value.expenseFen)
    || value.saleFen !== undefined || (value.firstEffectiveAt !== undefined && !positive(value.firstEffectiveAt))
    || (value.supplementUntil !== undefined && (!positive(value.supplementUntil) || !positive(value.firstEffectiveAt)
      || value.supplementUntil <= value.firstEffectiveAt))) return null;
  const { state, serviceFen, expenseFen, firstEffectiveAt, supplementUntil } = value;
  return { state, ...(serviceFen === undefined ? {} : { serviceFen }), ...(expenseFen === undefined ? {} : { expenseFen }),
    ...(firstEffectiveAt === undefined ? {} : { firstEffectiveAt }), ...(supplementUntil === undefined ? {} : { supplementUntil }) };
}

export function createRepairFeeService<T>(p: Ports<T>) {
  async function scope(tx: T, stageId: string, account: string) {
    const stage = await p.readStage(tx, stageId);
    if (!row(stage) || stage._id !== stageId || !id(stage.tradeId)) return null;
    const trade = await p.readTrade(tx, stage.tradeId);
    if (!row(trade) || trade._id !== stage.tradeId || trade.contactAccessVersion !== 1 || !positive(trade.version)
      || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
      || (trade.publisherAccountId !== account && trade.applicantAccountId !== account)) return null;
    return { stage, trade, tradeId: stage.tradeId, tradeVersion: trade.version,
      other: account === trade.publisherAccountId ? trade.applicantAccountId : trade.publisherAccountId };
  }

  async function history(tx: T, account: string, stageId: string, cursor: unknown, requestId: string) {
    const current = await scope(tx, stageId, account);
    if (!current) return rejected(requestId, 'STAGE_NOT_VISIBLE');
    const before = id(cursor) ? p.decodeCursor(account, stageId, cursor) : undefined;
    if (cursor !== undefined && !positive(before)) return rejected(requestId, 'INVALID_CURSOR', 'invalid-input');
    const page = await p.listFeeVersions(tx, stageId, positive(before) ? before : undefined);
    if (!row(page) || !Array.isArray(page.rows) || page.rows.length > 50 || typeof page.more !== 'boolean'
      || (page.more && page.rows.length === 0)) throw new Error('FEE_HISTORY_UNCONFIRMED');
    const items = [];
    let previous = positive(before) ? before : Infinity;
    const seen = new Set<string>();
    for (const fee of page.rows) {
      if (!row(fee) || !id(fee._id) || seen.has(fee._id) || fee.stageId !== stageId || fee.tradeId !== current.tradeId || !positive(fee.version)
        || !positive(fee.revision) || fee.revision >= previous || !id(fee.state) || !Object.hasOwn(stateLabel, fee.state)
        || !text(fee.name, 30) || typeof fee.willingToAdvance !== 'boolean' || !amount(fee.advanceLimitFen)
        || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen) || (fee.expiresAt !== undefined && !positive(fee.expiresAt))
        || !Array.isArray(fee.items) || !fee.items.length || fee.items.length > 20) throw new Error('FEE_HISTORY_UNCONFIRMED');
      seen.add(fee._id);
      previous = fee.revision;
      const lines = [];
      for (const line of fee.items) {
        if (!row(line) || line.lineNo !== lines.length + 1 || !text(line.name, 30) || !isCnyFen(line.amountFen)
          || (line.kind !== '服务费' && line.kind !== '实际支出')
          || (line.note !== undefined && (typeof line.note !== 'string' || Array.from(line.note).length > 300))) {
          throw new Error('FEE_HISTORY_UNCONFIRMED');
        }
        const proofIds = [];
        if (line.kind === '实际支出' && Array.isArray(line.proofIds) && line.proofIds.length <= 3 && line.proofIds.every(id)) {
          for (const proof of new Set(line.proofIds)) {
            if (await p.mayReadProof(tx, account, current.tradeId, fee._id, proof) === true) proofIds.push(proof);
          }
        }
        lines.push({ lineNo: line.lineNo, name: line.name, kind: line.kind, amountFen: line.amountFen,
          ...(line.note === undefined ? {} : { note: line.note }), ...(proofIds.length ? { proofIds } : {}) });
      }
      items.push({ feeVersionId: fee._id, stageId, version: fee.version, revision: fee.revision, name: fee.name,
        state: stateLabel[fee.state], items: lines, willingToAdvance: fee.willingToAdvance, serviceFen: fee.serviceFen, expenseFen: fee.expenseFen,
        ...(fee.advanceLimitFen === undefined ? {} : { advanceLimitFen: fee.advanceLimitFen }),
        ...(fee.expiresAt === undefined ? {} : { expiresAt: fee.expiresAt }) });
    }
    return { status: 'succeeded', requestId, value: { items,
      ...(page.more ? { nextCursor: p.encodeCursor(account, stageId, previous) } : {}) } } as const;
  }

  async function decide(tx: T, account: string, objectId: string, requestId: string, key: string, command?: Decide) {
    const fee = await p.readFee(tx, objectId);
    if (!row(fee) || fee._id !== objectId || !id(fee.stageId) || !id(fee.tradeId) || fee.approverId !== account) {
      return rejected(requestId, 'FEE_NOT_VISIBLE');
    }
    const current = await scope(tx, fee.stageId, account);
    if (!current || current.tradeId !== fee.tradeId || fee.authorId !== current.other) return rejected(requestId, 'FEE_NOT_VISIBLE');
    const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, objectId]), operation: 'public.fee.decide', operationKey: key }, p.sha256);
    if (!claim.ok) throw new Error('FEE_KEY_UNCONFIRMED');
    const digest = command && p.sha256(JSON.stringify([command.expectedVersion, command.decision, command.reason, command.linkedChangeVersion]));
    const prior = await p.readReceipt(tx, claim.documentId);
    if (prior !== null) {
      if (!row(prior) || prior._id !== claim.documentId || prior.operation !== 'fee.decide' || prior.accountId !== account
        || prior.objectId !== objectId || prior.tradeId !== fee.tradeId || prior.stageId !== fee.stageId || !id(prior.requestId)
        || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest) || !row(prior.value)
        || !positive(prior.value.version) || !positive(fee.version) || fee.version < prior.value.version
        || (prior.value.state !== '已生效' && prior.value.state !== '拒绝')) return rejected(requestId, 'FEE_NOT_VISIBLE');
      if (command && prior.digest !== digest) return rejected(requestId, 'OPERATION_KEY_CONFLICT', 'business-rejected');
      const settlement = settlementProjection(prior.value.settlement);
      if (!settlement) return rejected(requestId, 'FEE_NOT_VISIBLE');
      const original = { status: 'succeeded', requestId: prior.requestId, value: { state: prior.value.state, version: prior.value.version, settlement } } as const;
      return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
    }
    if (!command) return { status: 'unknown', requestId } as const;
    const { trade, tradeId, tradeVersion, stage } = current;
    const now = p.nowMilliseconds();
    if (!positive(now) || !digest || !/^[a-f0-9]{64}$/.test(digest) || fee.state !== 'pending' || fee.version !== command.expectedVersion
      || trade.pendingFeeId !== objectId || tradeVersion >= Number.MAX_SAFE_INTEGER
      || (trade.state !== 'active' && trade.state !== 'cancelled') || !id(trade.termsId)
      || (fee.expiresAt !== undefined && (!positive(fee.expiresAt) || now > fee.expiresAt))) {
      return rejected(requestId, 'FEE_VERSION_STALE', 'version-conflict');
    }
    const facts = await p.readDecisionFacts(tx, tradeId, objectId);
    if (!row(facts) || facts.tradeId !== tradeId || facts.tradeVersion !== tradeVersion || facts.feeId !== objectId
      || facts.feeVersion !== command.expectedVersion || facts.termsId !== trade.termsId || facts.kind !== 'independent-ordinary'
      || facts.complete !== true || facts.decideAllowed !== true || command.linkedChangeVersion !== undefined || fee.linkedChangeId != null
      || facts.linkedChangeId != null) return rejected(requestId, 'FEE_FACTS_UNCONFIRMED', 'business-rejected');
    await claimAccountWriteControl(tx, account, p);
    await claimAccountWriteControl(tx, current.other, p);
    if (await p.applyDecision(tx, { tradeId, tradeVersion, stageId: fee.stageId, feeId: objectId, feeVersion: command.expectedVersion,
      actor: account, decision: command.decision, reason: command.reason, at: now, requestId }) !== 1) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
    const after = await p.readFee(tx, objectId);
    const updated = await scope(tx, fee.stageId, account);
    const settlementRow = await p.readSettlement(tx, tradeId);
    const settlement = settlementProjection(settlementRow);
    const approved = command.decision === '同意';
    const state = approved ? 'effective' : 'rejected';
    const version = command.expectedVersion + 1;
    if (!row(after) || after._id !== objectId || after.tradeId !== tradeId || after.stageId !== fee.stageId
      || after.approverId !== account || after.authorId !== fee.authorId || after.version !== version || after.state !== state
      || !updated || updated.tradeId !== tradeId || updated.tradeVersion !== tradeVersion + 1 || updated.trade.termsId !== trade.termsId
      || updated.trade.state !== trade.state || updated.other !== current.other || updated.trade.pendingFeeId !== null
      || updated.stage.activeVersionId !== (approved ? objectId : stage.activeVersionId)
      || !row(settlementRow) || settlementRow.tradeId !== tradeId || settlementRow.termsId !== trade.termsId || !settlement) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
    if (!id(trade.objectId) || !positive(trade.round) || updated.trade.objectId !== trade.objectId || updated.trade.round !== trade.round) {
      throw new Error('FEE_NOTICE_SOURCE_UNCONFIRMED');
    }
    const value = { state: approved ? '已生效' as const : '拒绝' as const, version, settlement };
    await p.createReceipt(tx, claim.documentId, { _id: claim.documentId, accountId: account, objectId,
      tradeId, stageId: fee.stageId, operation: 'fee.decide', requestId, digest, decidedAt: now, value });
    for (const recipientId of [account, current.other]) {
      await p.notify(tx, { tradeId, objectId: trade.objectId, round: trade.round, receiptId: claim.documentId, feeId: objectId,
        recipientId, state: value.state, version, at: now, requestId });
    }
    return { status: 'succeeded', requestId, value } as const;
  }

  return async (input: unknown, lookup: boolean): Promise<CommandResult<unknown> | null> => {
    const query = lookup ? parseOperationResultQuery(input) : null;
    const request = lookup ? null : parseRepairFeeRequest(input);
    const envelope = request ?? query;
    if (!envelope || (query && (query.payload.module !== 'fee' || query.payload.originalOperation !== 'decide'))) return null;
    return p.runAtomic(async tx => {
      const { requestId, objectId } = envelope;
      const account = await p.resolveAccount(tx);
      if (!account) return rejected(requestId, 'ACCESS_DENIED');
      if (request?.operation === 'history') return history(tx, account, objectId, request.cursor, requestId);
      if (request?.operation === 'decide') return decide(tx, account, objectId, requestId, request.operationKey, request);
      if (query) return decide(tx, account, objectId, requestId, query.payload.originalOperationKey);
      return null;
    });
  };
}

function rejected(requestId: string, code: string, category: 'forbidden' | 'invalid-input' | 'business-rejected' | 'version-conflict' = 'forbidden') {
  return { status: 'rejected', requestId, error: { requestId, category, code } } as const;
}
