import { validateRepairApplicationNote } from './request-application-command';
import { parseCommandEnvelope } from './command';
import { validateBeijingServiceTimeRange } from './beijing-service-time-range';
import { validateRepairOtherPublicText } from './repair-other-public-text';
import { validatePublicImageCount } from './public-image-count';
import { parseCnyFen, isCnyFen } from './money';
import { parseFeeItemAmount, validateActualExpenseProofCount, validateFeeItemName, validateFeeItemNote,
  validateFeePlanItemCount, validateFeeStageName } from './fee-stage-fields';
import { createPrivateAddressBookTaskSnapshot, parsePrivateAddressBookEntryDraft, type PrivateAddressBookTaskSnapshot } from './private-address-book';

export type RepairPublicOperation = 'demand.publish' | 'application.submit' | 'application.update' | 'application.ackPolicy' | 'trade.selectApplicant';
export interface RepairPublicForm {
  readonly kind: '维修'; readonly title: string; readonly description: string; readonly communityId: string;
  readonly categoryId: string; readonly landmark?: string; readonly imageIds: readonly string[];
  readonly time: { readonly startDateTime: string; readonly endDateTime: string };
}
type Base = { readonly protocolVersion: 1; readonly requestId: string; readonly objectId: string; readonly operationKey: string };
type ApplicationFields = {
  readonly revisionId: string; readonly timeVersion: number; readonly priceVersion: number;
  readonly terms: { readonly note?: string; readonly estimateYuan?: string; readonly willingToAdvance?: boolean; readonly advanceLimitYuan?: string };
};

export type RepairPublicCommand =
  | (Base & { readonly operation: 'demand.publish'; readonly payload: {
    readonly form: RepairPublicForm; readonly privateData?: { readonly serviceAddress: PrivateAddressBookTaskSnapshot } } })
  | (Base & { readonly operation: 'application.submit'; readonly expectedVersion: number; readonly payload: ApplicationFields & {
    readonly profileId: string; readonly policyId?: string; readonly acknowledged?: boolean } })
  | (Base & { readonly operation: 'application.update'; readonly expectedVersion: number; readonly payload: ApplicationFields })
  | (Base & { readonly operation: 'application.ackPolicy'; readonly expectedVersion: number; readonly payload: {
    readonly policyId: string; readonly applicationRevisionId: string; readonly confirmed: true } })
  | (Base & { readonly operation: 'trade.selectApplicant'; readonly expectedVersion: number; readonly payload: {
    readonly demandVersion: number; readonly applicationId: string; readonly applicationVersion: number;
    readonly applicationRevisionId: string; readonly timeVersion: number; readonly priceVersion: number; readonly policyId: string } });

/** The transport is data only. Reject accessors, cycles and unexpected fields before interpretation. */
export function copyData(input: unknown, depth = 0): unknown {
  if (depth > 6) throw new Error('INVALID_DATA');
  if (input === null || typeof input === 'string' || typeof input === 'boolean' || (typeof input === 'number' && Number.isFinite(input))) return input;
  if (typeof input !== 'object' || input === null) throw new Error('INVALID_DATA');
  const keys = Object.keys(input);
  if (keys.length > 64) throw new Error('INVALID_DATA');
  if (Array.isArray(input)) {
    if (keys.length !== input.length || keys.some((key, i) => key !== String(i))) throw new Error('INVALID_DATA');
    return keys.map(key => { const d = Object.getOwnPropertyDescriptor(input, key); if (!d || !('value' in d)) throw new Error('INVALID_DATA'); return copyData(d.value, depth + 1); });
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(input, key);
    if (!d || !('value' in d)) throw new Error('INVALID_DATA');
    output[key] = copyData(d.value, depth + 1);
  }
  return output;
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function version(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function only(v: Record<string, unknown>, fields: readonly string[]) { return Object.keys(v).every(k => fields.includes(k)); }

export const repairProofMaxBytes = 5 * 1024 * 1024;

export function parseRepairFileCommand(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const { requestId, objectId, operation, expectedVersion, operationKey, payload } = parsed.value;
    if (!id(requestId) || !id(objectId) || !record(payload)) return null;
    const base = { requestId, objectId, operationKey };
    if (operation === 'complete' && version(expectedVersion) && Object.keys(payload).length === 0) {
      return { ...base, operation: 'file.complete', expectedVersion } as const;
    }
    if (operation !== 'prepare' || objectId !== 'me' || expectedVersion !== undefined
      || !only(payload, ['purpose', 'mime', 'sizeBytes', 'target']) || payload.purpose !== '交易凭据'
      || (payload.mime !== 'image/jpeg' && payload.mime !== 'image/png')
      || !version(payload.sizeBytes) || payload.sizeBytes > repairProofMaxBytes
      || !record(payload.target) || !only(payload.target, ['type', 'id'])
      || payload.target.type !== 'trades' || !id(payload.target.id)) return null;
    return { ...base, operation: 'file.prepare', tradeId: payload.target.id, sizeBytes: payload.sizeBytes, mime: payload.mime } as const;
  } catch { return null; }
}

export function parseRepairFileAccessQuery(input: unknown) {
  try {
    const q = copyData(input);
    if (!record(q) || !only(q, ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'])
      || q.protocolVersion !== 1 || !id(q.requestId) || !id(q.objectId) || q.operation !== 'getAccess'
      || !record(q.payload) || !only(q.payload, ['target', 'purpose']) || q.payload.purpose !== '交易凭据') return null;
    const target = q.payload.target;
    if (!record(target) || !only(target, ['type', 'id']) || target.type !== 'feeVersions' || !id(target.id)) return null;
    return { requestId: q.requestId, fileId: q.objectId, feeId: target.id };
  } catch { return null; }
}

export function parseRepairOrdersQuery(input: unknown) {
  try {
    const q = copyData(input);
    if (!record(q) || !only(q, ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'])
      || q.protocolVersion !== 1 || !id(q.requestId) || q.objectId !== 'me'
      || (q.operation !== 'mine' && q.operation !== 'list') || !record(q.payload)) return null;
    const p = q.payload;
    if (!only(p, q.operation === 'mine' ? ['kind', 'state', 'cursor'] : ['kind', 'state', 'cursor', 'side'])
      || (p.kind !== undefined && p.kind !== '维修' && (q.operation !== 'list' || p.kind !== '跑腿')) || (p.cursor !== undefined && (!id(p.cursor) || p.cursor.length > 1024))
      || (p.side !== undefined && p.side !== '发布方' && p.side !== '相对方')) return null;
    const states = q.operation === 'mine' ? ['申请中', '待重新接受', '已失效', '已撤回', '未选中', '已选中']
      : ['active', 'cancelled', 'ended'];
    if (p.state !== undefined && (!id(p.state) || !states.includes(p.state))) return null;
    return { requestId: q.requestId, operation: q.operation, kind: p.kind, side: p.side, state: p.state, cursor: p.cursor } as const;
  } catch { return null; }
}

export function parseRepairTradeQuery(input: unknown) {
  try {
    const q = copyData(input);
    if (!record(q) || !only(q, ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'])
      || q.protocolVersion !== 1 || !id(q.requestId) || !id(q.objectId) || q.operation !== 'get'
      || !record(q.payload) || Object.keys(q.payload).length !== 0) return null;
    return { requestId: q.requestId, tradeId: q.objectId };
  } catch { return null; }
}

export function parseRepairContactQuery(input: unknown) {
  try {
    const q = copyData(input);
    if (!record(q) || !only(q, ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'])
      || q.protocolVersion !== 1 || !id(q.requestId) || !id(q.objectId) || q.operation !== 'getContact'
      || !record(q.payload) || !only(q.payload, ['scope'])) return null;
    const scope = q.payload.scope;
    if (scope !== '交易联系' && scope !== '履约地址') return null;
    return { requestId: q.requestId, tradeId: q.objectId, scope: scope === '交易联系' ? 'trade-contact' : 'fulfillment-address' } as const;
  } catch { return null; }
}

export function parseRepairLifecycleCommand(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const { requestId, operationKey, objectId, operation, expectedVersion, payload } = parsed.value;
    if (!id(requestId) || !id(objectId) || !version(expectedVersion) || !record(payload)) return null;
    const base = { requestId, operationKey, objectId, expectedVersion };
    if (operation === 'bindPhone' && only(payload, ['phoneCode']) && id(payload.phoneCode)) {
      return { ...base, operation: 'account.bindPhone', phoneCode: payload.phoneCode } as const;
    }
    if (operation === 'requestCancel' && only(payload, ['reason', 'imageIds', 'keepIncurredFee'])
      && typeof payload.reason === 'string' && Array.from(payload.reason.trim()).length >= 1 && Array.from(payload.reason.trim()).length <= 500
      && (payload.imageIds === undefined || (Array.isArray(payload.imageIds) && payload.imageIds.length === 0))
      && (payload.keepIncurredFee === undefined || typeof payload.keepIncurredFee === 'boolean')) {
      return { ...base, operation: 'trade.requestCancel', reason: payload.reason.trim(), keepIncurredFee: payload.keepIncurredFee } as const;
    }
    if (operation === 'decideChange' && only(payload, ['decision', 'reason', 'keepIncurredFee']) && payload.decision === '拒绝'
      && typeof payload.reason === 'string' && Array.from(payload.reason.trim()).length >= 1 && Array.from(payload.reason.trim()).length <= 500
      && payload.keepIncurredFee === undefined) {
      return { ...base, operation: 'trade.decideChange', decision: '拒绝', reason: payload.reason.trim(), keepIncurredFee: undefined } as const;
    }
    if (operation === 'decideChange' && only(payload, ['decision', 'keepIncurredFee']) && payload.decision === '同意'
      && (payload.keepIncurredFee === undefined || typeof payload.keepIncurredFee === 'boolean')) {
      return { ...base, operation: 'trade.decideChange', decision: '同意', keepIncurredFee: payload.keepIncurredFee } as const;
    }
    return null;
  } catch { return null; }
}

export function parseRepairProposalWithdrawal(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const { requestId, objectId, operation, expectedVersion, operationKey, payload } = parsed.value;
    if (!id(requestId) || !id(objectId) || !version(expectedVersion) || expectedVersion >= Number.MAX_SAFE_INTEGER
      || !record(payload) || Object.keys(payload).length !== 0) return null;
    const base = { requestId, objectId, expectedVersion, operationKey };
    if (operation === 'withdrawChange') return { ...base, operation: 'trade.withdrawChange' } as const;
    if (operation === 'withdraw') return { ...base, operation: 'fee.withdraw' } as const;
    return null;
  } catch { return null; }
}

export function parseLinkedRepairProposal(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const { requestId, objectId, operation, expectedVersion, operationKey, payload } = parsed.value;
    if (!id(requestId) || !id(objectId) || !version(expectedVersion) || expectedVersion >= Number.MAX_SAFE_INTEGER || !record(payload)) return null;
    const base = { requestId, objectId, expectedVersion, operationKey };
    if (operation === 'proposeChange') {
      if (!only(payload, ['baseTermsId', 'proposal', 'linkedFeeVersionId']) || !id(payload.baseTermsId)
        || (payload.linkedFeeVersionId !== undefined && !id(payload.linkedFeeVersionId))
        || !record(payload.proposal) || !only(payload.proposal, ['content'])
        || !id(payload.proposal.content)) return null;
      return { ...base, operation: 'trade.proposeChange', baseTermsId: payload.baseTermsId,
        linkedFeeVersionId: payload.linkedFeeVersionId, content: payload.proposal.content } as const;
    }
    if (operation !== 'propose' || !only(payload, ['stageId', 'baseFeeVersionId', 'name', 'items', 'willingToAdvance', 'advanceLimitYuan', 'linkedChangeId'])
      || (payload.linkedChangeId !== undefined && !id(payload.linkedChangeId))
      || (payload.stageId !== undefined && !id(payload.stageId))
      || (payload.baseFeeVersionId !== undefined && !id(payload.baseFeeVersionId))
      || (payload.baseFeeVersionId !== undefined && !payload.stageId) || typeof payload.willingToAdvance !== 'boolean'
      || !Array.isArray(payload.items) || !validateFeePlanItemCount(payload.items.length).ok) return null;
    const stage = validateFeeStageName(payload.name);
    const limit = payload.willingToAdvance ? parseCnyFen(payload.advanceLimitYuan) : undefined;
    if (!stage.ok || (limit && !limit.ok) || (!payload.willingToAdvance && payload.advanceLimitYuan !== undefined)) return null;
    const items = [];
    const proofs = new Set<string>();
    let serviceFen = 0, expenseFen = 0;
    for (const line of payload.items) {
      if (!record(line) || !only(line, ['name', 'kind', 'amountYuan', 'note', 'proofIds']) || (line.kind !== '服务费' && line.kind !== '实际支出')) return null;
      const proofIds = line.proofIds;
      if (proofIds !== undefined) {
        if (line.kind !== '实际支出' || !Array.isArray(proofIds) || !validateActualExpenseProofCount(proofIds.length).ok
          || !proofIds.every(id)) return null;
        for (const proof of proofIds) {
          if (proofs.has(proof)) return null;
          proofs.add(proof);
        }
      }
      const name = validateFeeItemName(line.name), amount = parseFeeItemAmount(line.amountYuan), note = validateFeeItemNote(line.note);
      if (!name.ok || !amount.ok || !note.ok) return null;
      if (line.kind === '服务费') serviceFen += amount.value;
      else expenseFen += amount.value;
      items.push({ lineNo: items.length + 1, name: name.value, kind: line.kind, amountFen: amount.value,
        ...(note.value ? { note: note.value } : {}), ...(proofIds !== undefined ? { proofIds } : {}) });
    }
    if (!isCnyFen(serviceFen + expenseFen)) return null;
    return { ...base, operation: 'fee.propose', linkedChangeId: payload.linkedChangeId, stageId: payload.stageId,
      baseFeeVersionId: payload.baseFeeVersionId, name: stage.value, items, serviceFen, expenseFen,
      willingToAdvance: payload.willingToAdvance, ...(limit?.ok ? { advanceLimitFen: limit.value } : {}) } as const;
  } catch { return null; }
}

export function parseRepairFeeObjection(input: unknown) {
  const parsed = parseTradeObjectionCommand(input);
  if (!parsed || parsed.operation !== 'raiseObjection' || parsed.kind !== '费用') return null;
  const { requestId, objectId, expectedVersion, operationKey, body, feeVersionId } = parsed;
  return { requestId, objectId, expectedVersion, operationKey, body, feeVersionId };
}

/** Text-only local objection candidate. Evidence access requires a separate verified file flow. */
export function parseTradeObjectionCommand(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const { requestId, objectId, operation, expectedVersion, operationKey, payload } = parsed.value;
    if (!id(requestId) || !id(objectId) || !version(expectedVersion) || expectedVersion >= Number.MAX_SAFE_INTEGER
      || !record(payload)) return null;
    const base = { requestId, objectId, expectedVersion, operationKey };
    if (operation === 'raiseObjection' && only(payload, ['kind', 'body', 'feeVersionId'])
      && (payload.kind === '交付' || payload.kind === '费用') && typeof payload.body === 'string'
      && (payload.feeVersionId === undefined || id(payload.feeVersionId))) {
      const body = payload.body.trim();
      return body && Array.from(body).length <= 500
        ? { ...base, operation: 'raiseObjection', kind: payload.kind, body, feeVersionId: payload.feeVersionId } as const : null;
    }
    if (operation === 'requestRelease' && only(payload, ['lastNoteSeq']) && version(payload.lastNoteSeq)) {
      return { ...base, operation: 'requestRelease', lastNoteSeq: payload.lastNoteSeq } as const;
    }
    if (operation === 'decideChange' && only(payload, ['decision', 'reason'])
      && (payload.decision === '同意' || payload.decision === '拒绝')
      && (payload.decision !== '同意' || payload.reason === undefined)
      && (payload.reason === undefined || (typeof payload.reason === 'string' && Array.from(payload.reason.trim()).length <= 300))) {
      return { ...base, operation: 'decideChange', decision: payload.decision,
        reason: typeof payload.reason === 'string' ? payload.reason.trim() : undefined } as const;
    }
    return null;
  } catch { return null; }
}

export function parseRepairFeeRequest(input: unknown) {
  try {
    const data = copyData(input);
    if (!record(data) || data.protocolVersion !== 1 || !id(data.requestId) || !id(data.objectId) || !record(data.payload)) return null;
    const { objectId, requestId, payload } = data;
    if (data.operation === 'history') {
      if (!only(data, ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload']) || !only(payload, ['cursor'])
        || (payload.cursor !== undefined && !id(payload.cursor))) return null;
      return { operation: 'history', objectId, requestId, cursor: payload.cursor } as const;
    }
    const parsed = parseCommandEnvelope(data);
    if (!parsed.ok || data.operation !== 'decide' || !version(data.expectedVersion) || data.expectedVersion >= Number.MAX_SAFE_INTEGER
      || !only(payload, ['decision', 'reason', 'linkedChangeVersion'])
      || (payload.decision !== '同意' && payload.decision !== '拒绝')
      || (payload.reason !== undefined && (typeof payload.reason !== 'string' || Array.from(payload.reason.trim()).length > 300))
      || (payload.linkedChangeVersion !== undefined && !version(payload.linkedChangeVersion))) return null;
    return { operation: 'decide', objectId, requestId, expectedVersion: data.expectedVersion, operationKey: parsed.value.operationKey,
      decision: payload.decision, reason: typeof payload.reason === 'string' ? payload.reason.trim() : undefined,
      linkedChangeVersion: payload.linkedChangeVersion } as const;
  } catch { return null; }
}

/** Repair-only subset. Validate the draft before projecting the four task fields. */
export function parseRepairPublicCommand(input: unknown, onLegacyNote?: (note: string) => void): RepairPublicCommand | null {
  try {
    const parsed = parseCommandEnvelope(copyData(input));
    if (!parsed.ok) return null;
    const e = parsed.value; const p = e.payload;
    if (!id(e.requestId) || !id(e.objectId) || !record(p)) return null;
    const base = { protocolVersion: 1 as const, requestId: e.requestId, objectId: e.objectId, operationKey: e.operationKey };
    if (e.operation === 'publish') {
      if (e.objectId !== 'me' || e.expectedVersion !== undefined || !only(p, ['form', 'privateData']) || !record(p.form)) return null;
      let serviceAddress: PrivateAddressBookTaskSnapshot | undefined;
      if (p.privateData !== undefined) {
        if (!record(p.privateData) || !only(p.privateData, ['serviceAddress'])) return null;
        const address = parsePrivateAddressBookEntryDraft(p.privateData.serviceAddress);
        if (!address.ok) return null;
        serviceAddress = createPrivateAddressBookTaskSnapshot(address.value);
      }
      const f = p.form;
      if (!only(f, ['kind', 'title', 'description', 'communityId', 'categoryId', 'landmark', 'imageIds', 'time']) || f.kind !== '维修'
        || !id(f.communityId) || !id(f.categoryId) || !record(f.time) || !only(f.time, ['startDateTime', 'endDateTime'])) return null;
      const title = validateRepairOtherPublicText('title', f.title), description = validateRepairOtherPublicText('description', f.description);
      const landmark = validateRepairOtherPublicText('landmark', f.landmark ?? '');
      const time = validateBeijingServiceTimeRange(f.time);
      const images = f.imageIds ?? [];
      if (!title.ok || !description.ok || !landmark.ok || !time.ok || !Array.isArray(images)
        || !validatePublicImageCount(images.length).ok || !images.every(id) || new Set(images).size !== images.length) return null;
      return { ...base, operation: 'demand.publish', payload: { form: { kind: '维修', title: title.value, description: description.value,
        communityId: f.communityId, categoryId: f.categoryId, ...(f.landmark === undefined ? {} : { landmark: landmark.value }),
        imageIds: [...images], time: { startDateTime: time.startDateTime, endDateTime: time.endDateTime } },
        ...(serviceAddress ? { privateData: { serviceAddress } } : {}) } };
    }
    if (!version(e.expectedVersion)) return null;
    if (e.operation === 'ackPolicy') {
      if (!only(p, ['policyId', 'applicationRevisionId', 'confirmed']) || !id(p.policyId)
        || !id(p.applicationRevisionId) || p.confirmed !== true) return null;
      return { ...base, operation: 'application.ackPolicy', expectedVersion: e.expectedVersion,
        payload: { policyId: p.policyId, applicationRevisionId: p.applicationRevisionId, confirmed: true } };
    }
    if (e.operation === 'submit' || e.operation === 'update') {
      if (!id(p.revisionId) || !version(p.timeVersion) || !version(p.priceVersion) || !record(p.terms)
        || !only(p.terms, ['note', 'estimateYuan', 'willingToAdvance', 'advanceLimitYuan'])
        || (p.terms.willingToAdvance !== undefined && typeof p.terms.willingToAdvance !== 'boolean')
        || (p.terms.advanceLimitYuan !== undefined && !parseCnyFen(p.terms.advanceLimitYuan).ok)
        || (p.terms.estimateYuan !== undefined && !parseCnyFen(p.terms.estimateYuan).ok)) return null;
      const note = validateRepairApplicationNote(p.terms.note);
      if (!note.ok) return null;
      if (onLegacyNote && typeof p.terms.note === 'string' && p.terms.note !== (note.value || undefined)
        && Array.from(p.terms.note).length <= 300) onLegacyNote(p.terms.note);
      const fields = {
        revisionId: p.revisionId, timeVersion: p.timeVersion, priceVersion: p.priceVersion,
        terms: { ...(note.value ? { note: note.value } : {}),
          ...(p.terms.estimateYuan === undefined ? {} : { estimateYuan: p.terms.estimateYuan as string }),
          ...(p.terms.willingToAdvance === undefined ? {} : { willingToAdvance: p.terms.willingToAdvance as boolean }),
          ...(p.terms.advanceLimitYuan === undefined ? {} : { advanceLimitYuan: p.terms.advanceLimitYuan as string }) },
      };
      if (e.operation === 'update') {
        if (!only(p, ['revisionId', 'timeVersion', 'priceVersion', 'terms'])) return null;
        return { ...base, operation: 'application.update', expectedVersion: e.expectedVersion, payload: fields };
      }
      if (!only(p, ['revisionId', 'timeVersion', 'priceVersion', 'profileId', 'terms', 'policyId', 'acknowledged'])
        || !id(p.profileId) || (p.policyId !== undefined && !id(p.policyId))
        || (p.acknowledged !== undefined && typeof p.acknowledged !== 'boolean') || (p.acknowledged === true && !id(p.policyId))) return null;
      return { ...base, operation: 'application.submit', expectedVersion: e.expectedVersion, payload: {
        ...fields, profileId: p.profileId,
        ...(p.policyId === undefined ? {} : { policyId: p.policyId as string }),
        ...(p.acknowledged === undefined ? {} : { acknowledged: p.acknowledged as boolean }) } };
    }
    if (e.operation === 'selectApplicant') {
      if (!only(p, ['demandVersion', 'applicationId', 'applicationVersion', 'applicationRevisionId', 'timeVersion', 'priceVersion', 'policyId'])
        || !version(p.demandVersion) || !id(p.applicationId) || !version(p.applicationVersion) || !id(p.applicationRevisionId)
        || !version(p.timeVersion) || !version(p.priceVersion) || !id(p.policyId)) return null;
      return { ...base, operation: 'trade.selectApplicant', expectedVersion: e.expectedVersion, payload: {
        demandVersion: p.demandVersion, applicationId: p.applicationId, applicationVersion: p.applicationVersion,
        applicationRevisionId: p.applicationRevisionId, timeVersion: p.timeVersion, priceVersion: p.priceVersion, policyId: p.policyId } };
    }
    return null;
  } catch { return null; }
}
