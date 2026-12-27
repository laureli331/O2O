import { calculateCommissionFen } from '../contracts/commission-policy';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { parseRepairFeeObjection } from '../contracts/repair-public-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';

type Row = Record<string, unknown>;
export const repairSupplementHour = 60 * 60 * 1000;
export const repairSupplementWindow = 72 * repairSupplementHour;
export const repairRevisionWindow = 24 * repairSupplementHour;

export function supplementRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function supplementId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
export function supplementTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
export function supplementSnapshot(row: Row, value: unknown) {
  return supplementRow(value) && Object.entries(row).every(([key, expected]) => JSON.stringify(value[key]) === JSON.stringify(expected));
}

export interface RepairSupplementStore<T> {
  readonly ordering?: RepairSupplementOrdering<T>;
  readonly readAdmission: (tx: T, id: string) => Promise<unknown>;
  readonly insertAdmission: (tx: T, id: string, value: Row) => Promise<void>;
  readonly updateAdmission: (tx: T, id: string, patch: Row) => Promise<void>;
  readonly readCommission: (tx: T, tradeId: string) => Promise<unknown>;
  readonly insertCommission: (tx: T, tradeId: string, value: Row) => Promise<void>;
  readonly readFeeObjections: (tx: T, tradeId: string) => Promise<unknown>;
  readonly readObjectionReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly insertObjectionNote: (tx: T, id: string, value: Row) => Promise<void>;
  readonly writeFeeObjection: (tx: T, tradeId: string, value: Row, exists: boolean) => Promise<void>;
  readonly updateTrade: (tx: T, id: string, patch: Row) => Promise<void>;
  readonly updateSettlement: (tx: T, id: string, patch: Row) => Promise<void>;
}

export interface RepairSupplementOrdering<T> {
  /** Persist the admission in the trade's ordering domain, in the same transaction as its pointer. */
  readonly record: (tx: T, admission: Row) => Promise<{ readonly sequence: number }>;
  /** A sealed watermark covers all durable ingress through this instant, including the instant itself. */
  readonly coverage: (tx: T, tradeId: string) => Promise<unknown>;
}

export async function coversRepairSupplement<T>(ordering: RepairSupplementOrdering<T>, tx: T, tradeId: string, deadline: number, now: number) {
  const evidence = await ordering.coverage(tx, tradeId);
  return supplementRow(evidence) && evidence.tradeId === tradeId && supplementTime(evidence.through)
    && evidence.through >= deadline && evidence.through <= now && Number.isSafeInteger(evidence.sequence)
    && Number(evidence.sequence) >= 0 && evidence.pending === false;
}

interface FirstFeePorts<T> {
  readonly readSettlement: (tx: T, id: string) => Promise<unknown>;
  readonly readStage: (tx: T, id: string) => Promise<unknown>;
  readonly readFee: (tx: T, id: string) => Promise<unknown>;
  readonly readFacts: (tx: T, id: string) => Promise<unknown>;
  readonly updateScope: (tx: T, id: string, patch: Row) => Promise<unknown>;
  readonly readCommission: RepairSupplementStore<T>['readCommission'];
}

export async function captureRepairFirstFeeAtEnd<T>(p: FirstFeePorts<T>, tx: T, trade: Row, terminalVersion: number) {
  const tradeId = trade._id;
  if (!supplementId(tradeId) || trade.feeObjectionId != null || trade.firstFeeAtEnd !== undefined
    || await p.readCommission(tx, tradeId) !== null) return null;
  const settlement = await p.readSettlement(tx, tradeId);
  if (!supplementRow(settlement) || settlement.tradeId !== tradeId || settlement.termsId !== trade.termsId
    || (settlement.state !== '待定' && settlement.state !== '待确认') || settlement.serviceFen !== undefined
    || settlement.expenseFen !== undefined || settlement.firstEffectiveAt !== undefined || settlement.supplementUntil !== undefined) return null;
  const facts = await p.readFacts(tx, tradeId);
  if (!supplementRow(facts) || facts.tradeId !== tradeId || facts.termsId !== trade.termsId || facts.tradeVersion !== trade.version
    || facts.complete !== true || facts.allowed !== true || facts.kind !== 'ordinary' || facts.otherStagesFen !== 0
    || !Array.isArray(facts.stageIds) || !facts.stageIds.every(supplementId) || new Set(facts.stageIds).size !== facts.stageIds.length
    || facts.pendingChangeId !== null || facts.pendingFeeId !== (trade.pendingFeeId ?? null)) return null;
  for (const stageId of facts.stageIds) {
    const stage = await p.readStage(tx, stageId);
    if (!supplementRow(stage) || stage._id !== stageId || stage.tradeId !== tradeId || stage.activeVersionId !== undefined) return null;
  }
  if (supplementId(trade.pendingFeeId)) {
    const pending = await p.readFee(tx, trade.pendingFeeId);
    return supplementRow(pending) && pending._id === trade.pendingFeeId && pending.tradeId === tradeId && pending.state === 'pending'
      && supplementId(pending.stageId) && facts.stageIds.includes(pending.stageId)
      && pending.linkedChangeId == null && pending.expiresAt === undefined ? 'pending' as const : null;
  }
  const patch = { tradeVersion: terminalVersion };
  if (await p.updateScope(tx, tradeId, patch) !== 1 || !supplementSnapshot({ ...facts, ...patch }, await p.readFacts(tx, tradeId))) {
    throw new Error('REPAIR_FIRST_FEE_AT_END_UNCONFIRMED');
  }
  return 'unknown' as const;
}

export function supplementEligibility(trade: Row, settlement: unknown, at: number) {
  if (trade.state !== 'ended' || !['unknown', 'pending'].includes(String(trade.firstFeeAtEnd))
    || !supplementTime(trade.dueAt) || !supplementTime(trade.endedAt) || trade.endedAt <= trade.dueAt || at < trade.endedAt
    || !supplementRow(settlement) || settlement.tradeId !== trade._id || settlement.termsId !== trade.termsId) return null;
  if (settlement.firstEffectiveAt === undefined && settlement.supplementUntil === undefined) {
    return (settlement.state === '待定' || settlement.state === '待确认')
      && settlement.serviceFen === undefined && settlement.expenseFen === undefined ? { settlement, until: null } : null;
  }
  const until = settlement.supplementUntil;
  return supplementTime(settlement.firstEffectiveAt) && settlement.firstEffectiveAt >= trade.endedAt && settlement.firstEffectiveAt <= at
    && supplementTime(until) && until === settlement.firstEffectiveAt + repairSupplementWindow
    && isCnyFen(settlement.serviceFen) && isCnyFen(settlement.expenseFen)
    && ['补费中', '异议中', '可计佣'].includes(String(settlement.state)) ? { settlement, until } : null;
}

type AdmissionOperation = 'fee.decide' | 'trade.raiseObjection';
export function supplementAdmissionField(operation: AdmissionOperation) {
  return operation === 'fee.decide' ? 'supplementDecisionAdmissionId' : 'supplementObjectionAdmissionId';
}
export function hasRepairSupplementAdmission(trade: Row) {
  return trade.supplementDecisionAdmissionId != null || trade.supplementObjectionAdmissionId != null;
}

export async function repairSupplementAdmission<T>(store: RepairSupplementStore<T>, tx: T, trade: Row,
  value: { id: string; actor: string; digest: string; operation: AdmissionOperation; target: string; subjectFeeId?: string; version: number;
    requestId: string; at: number; operationKey?: string; payload?: readonly unknown[] },
  admit: boolean) {
  const { id, actor, digest, operation, target, subjectFeeId, version, requestId, at } = value;
  const field = supplementAdmissionField(operation);
  if (!supplementId(trade._id)) throw new Error('SUPPLEMENT_TRADE_UNCONFIRMED');
  const identity = { _id: id, tradeId: trade._id, actor, digest, operation, target, version, state: 'received' };
  const previous = await store.readAdmission(tx, id);
  if (trade[field] != null) {
    if (trade[field] !== id) return 'blocked' as const;
    if (!supplementSnapshot(identity, previous)) return 'conflict' as const;
    if (!supplementRow(previous) || !supplementTime(previous.receivedAt) || previous.receivedAt > at
      || !supplementId(previous.requestId)) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
    if (store.ordering && (!supplementTime(previous.sequence) || !supplementId(value.operationKey)
      || !Array.isArray(value.payload) || !supplementSnapshot({ operationKey: value.operationKey, payload: value.payload }, previous.original))) {
      throw new Error('SUPPLEMENT_RECOVERY_INPUT_UNCONFIRMED');
    }
    if (operation === 'trade.raiseObjection' && !supplementId(previous.subjectFeeId)) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
    return { id, at: previous.receivedAt, requestId: previous.requestId, subjectFeeId: previous.subjectFeeId };
  }
  if (!admit || previous !== null) return 'blocked' as const;
  const record = { ...identity, requestId, receivedAt: at, ...(subjectFeeId ? { subjectFeeId } : {}) };
  let durable: Row = record;
  if (store.ordering) {
    if (!supplementId(value.operationKey) || !Array.isArray(value.payload)) throw new Error('SUPPLEMENT_RECOVERY_INPUT_UNCONFIRMED');
    const original = { operationKey: value.operationKey, payload: value.payload };
    const { sequence } = await store.ordering.record(tx, { ...record, original });
    if (!supplementTime(sequence)) throw new Error('SUPPLEMENT_ADMISSION_ORDER_UNCONFIRMED');
    durable = { ...record, original, sequence };
  }
  await store.insertAdmission(tx, id, durable);
  await store.updateTrade(tx, trade._id, { [field]: id });
  if (!supplementSnapshot(durable, await store.readAdmission(tx, id))) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
  return { id, at, requestId, subjectFeeId };
}

export async function finishRepairSupplementAdmission<T>(store: RepairSupplementStore<T>, tx: T, tradeId: string,
  id: string, operation: AdmissionOperation, at: number) {
  const patch = { state: 'processed', processedAt: at };
  await store.updateAdmission(tx, id, patch);
  await store.updateTrade(tx, tradeId, { [supplementAdmissionField(operation)]: null });
  if (!supplementSnapshot(patch, await store.readAdmission(tx, id))) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
}

interface ObjectionPorts<T> extends AccountWriteControlStore<T> {
  readonly store: RepairSupplementStore<T>;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readSettlement: (tx: T, id: string) => Promise<unknown>;
  readonly readFee: (tx: T, id: string) => Promise<unknown>;
  readonly readStage: (tx: T, id: string) => Promise<unknown>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly nowMilliseconds: () => number;
  readonly sha256: IdempotencySha256Utf8Hex;
}

function repairSupplementReject(requestId: string, code: string, category: 'forbidden' | 'business-rejected' = 'business-rejected') {
  return { status: 'rejected', requestId, error: { requestId, category, code } } as const;
}

export function readRepairFeeObjections(value: unknown, tradeId: string, until: number | null) {
  if (value === null) return { current: null, blocking: false };
  if (!supplementRow(value) || value._id !== tradeId || value.tradeId !== tradeId || !supplementId(value.objectionId)
    || !supplementTime(value.version) || !supplementTime(value.receivedAt)
    || until === null || value.effectiveDeadline !== until || value.receivedAt > until
    || !['有效', '解除中', '已解除'].includes(String(value.state))) return null;
  return { current: value, blocking: value.state !== '已解除' };
}

export async function readRepairSupplementActive<T>(p: Pick<ObjectionPorts<T>, 'readFee' | 'readStage'>,
  tx: T, tradeId: string, settlement: Row) {
  const feeId = settlement.supplementActiveFeeId;
  const fee = supplementId(feeId) ? await p.readFee(tx, feeId) : null;
  const stage = supplementRow(fee) && supplementId(fee.stageId) ? await p.readStage(tx, fee.stageId) : null;
  if (!supplementId(feeId) || !supplementRow(fee) || fee._id !== feeId || fee.tradeId !== tradeId || fee.state !== 'effective'
    || !supplementTime(fee.version) || !supplementRow(stage) || stage._id !== fee.stageId || stage.tradeId !== tradeId
    || stage.activeVersionId !== feeId || fee.serviceFen !== settlement.serviceFen || fee.expenseFen !== settlement.expenseFen) return null;
  return { feeId, fee, stage };
}

export function createRepairFeeObjection<T>(p: ObjectionPorts<T>) {
  return async (input: unknown, lookup: boolean, phase: 'admit' | 'apply' = 'admit') => {
    const command = lookup ? null : parseRepairFeeObjection(input);
    const query = lookup ? parseOperationResultQuery(input) : null;
    const envelope = command ?? query;
    const key = command?.operationKey ?? query?.payload.originalOperationKey;
    if (!envelope || !key || (query && (query.payload.module !== 'trade' || query.payload.originalOperation !== 'raiseObjection'))) return null;
    const { objectId: tradeId } = envelope;
    const reject = (code: string) => repairSupplementReject(envelope.requestId, code);
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      const trade = await p.readTrade(tx, tradeId);
      if (!actor || !supplementRow(trade) || trade._id !== tradeId || !supplementId(trade.publisherAccountId)
        || !supplementId(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
        || (actor !== trade.publisherAccountId && actor !== trade.applicantAccountId)) {
        return repairSupplementReject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
      }
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, tradeId]), operation: 'public.trade.raiseObjection', operationKey: key }, p.sha256);
      if (!claim.ok) throw new Error('SUPPLEMENT_OBJECTION_UNCONFIRMED');
      const id = claim.documentId;
      const digest = command && p.sha256(JSON.stringify([command.expectedVersion, command.body, command.feeVersionId]));
      const prior = await p.readReceipt(tx, id);
      const noteId = id + '_objection_note';
      if (prior !== null) {
        if (!supplementRow(prior) || prior._id !== id || prior.accountId !== actor || prior.objectId !== tradeId
          || prior.operation !== 'trade.raiseObjection' || !supplementId(prior.requestId) || !supplementRow(prior.value)
          || !supplementId(prior.value.objectionId) || !supplementTime(prior.value.version) || !supplementTime(prior.value.receivedAt)
          || prior.value.state !== '有效' || !supplementSnapshot({ _id: noteId, actor, tradeId, ...prior.value },
            await p.store.readObjectionReceipt(tx, id))) return reject('RESULT_NOT_VISIBLE');
        if (command && digest !== prior.digest) return reject('OPERATION_KEY_CONFLICT');
        const original = { status: 'succeeded', requestId: prior.requestId,
          value: { objectionId: prior.value.objectionId, version: prior.value.version, receivedAt: prior.value.receivedAt, state: prior.value.state } } as const;
        return command ? original : { status: 'succeeded', requestId: envelope.requestId, value: { original } } as const;
      }
      if (!command || !digest) return { status: 'unknown', requestId: envelope.requestId } as const;
      const at = p.nowMilliseconds();
      const eligibility = supplementTime(at) ? supplementEligibility(trade, await p.readSettlement(tx, tradeId), at) : null;
      const firstAdmission = trade.supplementObjectionAdmissionId == null;
      const activeFeeId = eligibility?.settlement.supplementActiveFeeId;
      if (!eligibility?.until || !supplementId(activeFeeId) || await p.store.readCommission(tx, tradeId) !== null
        || (firstAdmission && (trade.version !== command.expectedVersion || at > eligibility.until
          || (command.feeVersionId !== undefined && command.feeVersionId !== activeFeeId)))) {
        return reject('OBJECTION_TOO_LATE');
      }
      if (!await readRepairSupplementActive(p, tx, tradeId, eligibility.settlement)) throw new Error('SUPPLEMENT_ACTIVE_FEE_UNCONFIRMED');
      const existing = readRepairFeeObjections(await p.store.readFeeObjections(tx, tradeId), tradeId, eligibility.until);
      if (!existing || (existing.current && (!supplementTime(existing.current.version)
        || existing.current.version >= Number.MAX_SAFE_INTEGER))) return reject('OBJECTION_UNCONFIRMED');
      if (phase === 'admit' && firstAdmission) {
        for (const party of [trade.publisherAccountId, trade.applicantAccountId]) await claimAccountWriteControl(tx, party, p);
      }
      const admission = await repairSupplementAdmission(p.store, tx, trade, { id, actor, digest, operation: 'trade.raiseObjection',
        target: tradeId, subjectFeeId: activeFeeId, version: command.expectedVersion, requestId: envelope.requestId, at,
        operationKey: key, payload: [command.expectedVersion, command.body, command.feeVersionId ?? null] }, phase === 'admit');
      if (typeof admission === 'string') {
        if (phase === 'apply') throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
        return reject(admission === 'conflict' ? 'OPERATION_KEY_CONFLICT' : 'SUPPLEMENT_REQUEST_PENDING');
      }
      if (admission.at > eligibility.until || (command.feeVersionId !== undefined && command.feeVersionId !== admission.subjectFeeId)) {
        throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
      }
      if (phase === 'admit') {
        if (!supplementSnapshot({ supplementObjectionAdmissionId: id }, await p.readTrade(tx, tradeId))) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
        return { status: 'admitted' } as const;
      }
      for (const party of [trade.publisherAccountId, trade.applicantAccountId]) await claimAccountWriteControl(tx, party, p);
      const value = { objectionId: existing.blocking ? existing.current?.objectionId : id + '_objection',
        version: existing.blocking ? Number(existing.current?.version) + 1 : 1, receivedAt: admission.at, state: '有效' };
      const note = { _id: noteId, actor, tradeId, ...value, body: command.body,
        feeVersionId: admission.subjectFeeId };
      // Keep the original note with its receipt, even after subsequent objections are appended or released.
      await p.store.insertObjectionNote(tx, noteId, note);
      const summary = { _id: tradeId, tradeId, effectiveDeadline: eligibility.until, ...value };
      await p.store.writeFeeObjection(tx, tradeId, summary, existing.current !== null);
      await p.store.updateSettlement(tx, tradeId, { state: '异议中' });
      const receipt = { _id: id, accountId: actor, objectId: tradeId, operation: 'trade.raiseObjection',
        requestId: admission.requestId, digest, value };
      await p.createReceipt(tx, id, receipt);
      await finishRepairSupplementAdmission(p.store, tx, tradeId, id, 'trade.raiseObjection', at);
      if (!supplementSnapshot(note, await p.store.readObjectionReceipt(tx, id))
        || !supplementSnapshot(summary, await p.store.readFeeObjections(tx, tradeId))
        || !supplementSnapshot(receipt, await p.readReceipt(tx, id))
        || !supplementSnapshot({ ...trade, supplementObjectionAdmissionId: null }, await p.readTrade(tx, tradeId))
        || !supplementSnapshot({ ...eligibility.settlement, state: '异议中' }, await p.readSettlement(tx, tradeId))) {
        throw new Error('SUPPLEMENT_OBJECTION_UNCONFIRMED');
      }
      return { status: 'succeeded', requestId: admission.requestId, value } as const;
    });
  };
}

export function buildRepairMainCommission(trade: Row, settlement: Row, at: number) {
  const locked = trade.commissionTerms;
  const basisFen = settlement.serviceFen;
  if (!supplementId(trade._id) || !supplementId(trade.applicantAccountId) || !supplementId(trade.policyId)
    || !supplementId(settlement.supplementActiveFeeId) || !isCnyFen(basisFen) || !supplementRow(locked)
    || typeof locked.rateBasisPoints !== 'number' || (locked.capFen !== null && typeof locked.capFen !== 'number')) return null;
  const snapshot = { rateBasisPoints: locked.rateBasisPoints, capFen: locked.capFen };
  const commissionFen = calculateCommissionFen(basisFen, snapshot);
  const month = new Date(at + 8 * repairSupplementHour).toISOString().slice(0, 7);
  return { _id: trade._id, tradeId: trade._id, accountId: trade.applicantAccountId, policyId: trade.policyId,
    commissionTerms: snapshot, basisFen, commissionFen, formedAt: at, month, feeVersionId: settlement.supplementActiveFeeId };
}
