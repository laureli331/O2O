import type { parseRepairTradeQuery } from '../contracts/repair-public-command';
import type { CommandResult } from '../contracts/result';
import { isCnyFen } from '../contracts/money';
import { readRepairTradeBinding, type ContactReadPorts } from './repair-trade-contact';
import type { RepairLifecycleFacts } from './repair-lifecycle';
import { settlementProjection, type RepairFeePorts } from './repair-fee';
import { matchesRepairApplicationRevision } from './repair-application-version';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Query = NonNullable<ReturnType<typeof parseRepairTradeQuery>>;
type Row = Record<string, unknown>;
type Ports<T> = ContactReadPorts<T> & Pick<RepairPublicGatewayPorts<T>, 'runAtomic' | 'sha256' | 'readApplicationRevision'>
  & Pick<RepairLifecycleFacts<T>, 'readLifecycle' | 'readChange'> & {
    readonly fee?: Pick<RepairFeePorts<T>, 'readFee' | 'readSettlement'>;
    readonly readProtection?: (tx: T, id: string) => Promise<unknown>;
  };

function row(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function time(value: unknown): value is number {
  return positive(value) && value <= 8640000000000000 - 28800000;
}

function changeProjection(value: unknown) {
  if (!row(value) || !id(value.changeId) || !positive(value.version) || value.state !== 'pending'
    || !id(value.baseTermsId) || value.decisionAllowed !== false
    || (value.kind !== 'content' && value.kind !== 'extension' && value.kind !== 'cancel')
    || (value.reason !== undefined && !id(value.reason))
    || (value.linkedFeeVersionId !== undefined && !id(value.linkedFeeVersionId))) return null;
  const proposal = value.proposal;
  if (value.kind === 'content' && (!row(proposal) || !id(proposal.content))) return null;
  if (value.kind === 'extension' && !time(value.dueAt)) return null;
  return {
    changeId: value.changeId, version: value.version, kind: value.kind, state: value.state, baseTermsId: value.baseTermsId,
    decisionAllowed: false, ...(row(proposal) && id(proposal.content) ? { proposal: { content: proposal.content } } : {}),
    ...(time(value.dueAt) ? { dueAt: value.dueAt } : {}), ...(id(value.reason) ? { reason: value.reason } : {}),
    ...(id(value.linkedFeeVersionId) ? { linkedFeeVersionId: value.linkedFeeVersionId } : {}),
  } as const;
}

function objectionProjection(value: unknown) {
  if (!row(value) || !id(value.objectionId) || !positive(value.version) || !time(value.receivedAt)
    || (value.kind !== 'delivery' && value.kind !== 'fee') || (value.state !== 'active' && value.state !== 'releasing')
    || !(value.lastNoteSeq === 0 || positive(value.lastNoteSeq))) return null;
  return { objectionId: value.objectionId, version: value.version, kind: value.kind, state: value.state,
    receivedAt: value.receivedAt, lastNoteSeq: value.lastNoteSeq };
}

export function projectRepairTradeCard(trade: unknown) {
  if (!row(trade) || !id(trade.tradeId) || !positive(trade.version) || !id(trade.roundId) || !id(trade.termsId)
    || (trade.kind !== '维修' && trade.kind !== '跑腿') || (trade.side !== '发布方' && trade.side !== '相对方') || !time(trade.dueAt)
    || (trade.state !== 'active' && trade.state !== 'ended' && trade.state !== 'cancelled' && trade.state !== '故障暂停')
    || (trade.state === 'active' || trade.state === '故障暂停' ? trade.endedAt !== undefined : !time(trade.endedAt))) return null;
  return { tradeId: trade.tradeId, version: trade.version, roundId: trade.roundId, kind: trade.kind, side: trade.side,
    state: trade.state, termsId: trade.termsId, dueAt: trade.dueAt, ...(time(trade.endedAt) ? { endedAt: trade.endedAt } : {}) } as const;
}

/** Rebuild the same allowlisted DTO at the server and client boundaries. */
export function projectRepairTrade(value: unknown, tradeId: string) {
  if (!row(value) || !row(value.terms)) return null;
  const { terms, feeState, protectionUntil } = value;
  const trade = projectRepairTradeCard(value.trade);
  if (!trade || trade.tradeId !== tradeId || terms.termsId !== trade.termsId || !positive(terms.revision) || !id(terms.content)
    || !time(terms.startAt) || !time(trade.dueAt) || terms.dueAt !== trade.dueAt || terms.startAt >= trade.dueAt
    || (terms.serviceFeeFen !== undefined && !isCnyFen(terms.serviceFeeFen))
    || (trade.kind === '跑腿' && (!isCnyFen(terms.serviceFeeFen) || typeof terms.advanceAllowed !== 'boolean'
      || (terms.advanceAllowed ? !isCnyFen(terms.advanceLimitFen) || terms.advanceLimitFen <= 0 : terms.advanceLimitFen !== null)))
    || (protectionUntil !== undefined && (!time(protectionUntil) || protectionUntil < trade.dueAt
      || (trade.state !== 'active' && trade.state !== '故障暂停')))
    || (feeState !== '待定' && feeState !== '待确认' && feeState !== '补费中' && feeState !== '异议中' && feeState !== '可计佣')
    || !Array.isArray(value.changes) || value.changes.length > 3 || !Array.isArray(value.objections) || value.objections.length > 2
    || !Array.isArray(value.actions) || value.actions.length !== 1 || value.actions[0] !== 'trade.get') return null;
  const changes = value.changes.map(changeProjection);
  const objections = value.objections.map(objectionProjection);
  if (changes.some(change => !change || change.baseTermsId !== terms.termsId)
    || objections.some(objection => !objection)
    || new Set(changes.map(change => change?.kind)).size !== changes.length
    || new Set(objections.map(objection => objection?.kind)).size !== objections.length
    || ((trade.state === 'cancelled' || trade.state === 'ended') && changes.length)) return null;
  return {
    trade,
    terms: { termsId: terms.termsId, revision: terms.revision, content: terms.content, startAt: terms.startAt, dueAt: trade.dueAt,
      ...(isCnyFen(terms.serviceFeeFen) ? { serviceFeeFen: terms.serviceFeeFen } : {}),
      ...(trade.kind === '跑腿' && typeof terms.advanceAllowed === 'boolean' && (terms.advanceLimitFen === null || isCnyFen(terms.advanceLimitFen))
        ? { advanceAllowed: terms.advanceAllowed, advanceLimitFen: terms.advanceLimitFen } : {}) },
    changes: changes.filter(change => change !== null), objections: objections.filter(objection => objection !== null),
    ...(time(protectionUntil) ? { protectionUntil } : {}), feeState, actions: ['trade.get'],
  } as const;
}

export type RepairTradeDetail = NonNullable<ReturnType<typeof projectRepairTrade>>;

export async function readTradeChanges<T>(ports: Pick<Ports<T>, 'readChange'>, tx: T, trade: Row, facts: Row, viewer: string, now: number) {
  const changes = [];
  for (const [kind, key] of [['content', facts.pendingChangeId], ['cancel', trade.pendingCancelId],
    ['extension', trade.pendingExtensionId]] as const) {
    if (key == null) continue;
    if (!id(key) || trade.state !== 'active') return null;
    const change = await ports.readChange(tx, key);
    if (!row(change) || change._id !== key || change.tradeId !== trade._id || change.kind !== kind
      || change.baseTermsId !== trade.termsId || change.state !== 'pending' || !time(change.receivedAt)
      || change.receivedAt < Number(trade.confirmedAt) || change.receivedAt > now
      || (change.expiresAt !== undefined && (!time(change.expiresAt) || change.expiresAt <= now))
      || ![trade.publisherAccountId, trade.applicantAccountId].includes(change.authorId)
      || ![trade.publisherAccountId, trade.applicantAccountId].includes(change.reviewerId)
      || change.authorId === change.reviewerId || (change.authorId !== viewer && change.reviewerId !== viewer)
      || (kind === 'extension' && (!time(change.dueAt) || change.dueAt <= Number(trade.dueAt)))
      || (change.feeVersionId !== undefined && change.feeVersionId !== trade.pendingFeeId)) return null;
    changes.push({ changeId: key, version: change.version, kind, state: change.state, baseTermsId: change.baseTermsId,
      decisionAllowed: false, proposal: kind === 'content' ? change.proposal : undefined,
      dueAt: kind === 'extension' ? change.dueAt : undefined, reason: change.reason, linkedFeeVersionId: change.feeVersionId });
  }
  return changes;
}

async function readObjections<T>(ports: Ports<T>, tx: T, trade: Row, viewer: string, now: number) {
  const objections = [];
  for (const [kind, key] of [['delivery', trade.openObjectionId], ['fee', trade.feeObjectionId]] as const) {
    if (key == null) continue;
    if (!id(key)) return null;
    const objection = await ports.readObjection(tx, key, viewer);
    if (!row(objection) || objection._id !== key || objection.tradeId !== trade._id || objection.kind !== kind
      || objection.resolvedAt != null || (objection.viewerId !== undefined && objection.viewerId !== viewer)
      || !time(objection.receivedAt) || objection.receivedAt > now || objection.receivedAt < Number(trade.confirmedAt)
      || (kind === 'delivery' && (trade.state !== 'active' || ![trade.publisherAccountId, trade.applicantAccountId].includes(objection.openedBy)
        || objection.receivedAt > Number(trade.dueAt) || objection.effectiveDeadline !== trade.dueAt))) return null;
    objections.push({ objectionId: key, version: objection.version, kind, state: objection.state,
      receivedAt: objection.receivedAt, lastNoteSeq: objection.lastNoteSeq });
  }
  return objections;
}

async function readProtection<T>(ports: Ports<T>, tx: T, trade: Row, facts: Row, now: number) {
  const keys = trade.activeProtectionIds ?? [];
  if (!Array.isArray(keys) || new Set(keys).size !== keys.length || facts.protected !== (keys.length > 0)) return null;
  if (!keys.length) return facts.effectiveDeadline === trade.dueAt ? { blocked: false } : null;
  if (!ports.readProtection || trade.state !== 'active') return null;
  let blocked = false;
  let until: number | undefined;
  for (const key of keys) {
    if (!id(key)) return null;
    const protection = await ports.readProtection(tx, key);
    if (!row(protection) || protection._id !== key || protection.tradeId !== trade._id || protection.termsId !== trade.termsId
      || !positive(protection.version) || !id(protection.incidentId) || !time(protection.checkedAt) || protection.checkedAt > now
      || (protection.state !== '阻断中' && protection.state !== '恢复保护')) return null;
    if (protection.state === '阻断中') blocked = true;
    if (protection.protectUntil !== undefined) {
      if (!time(protection.protectUntil) || protection.protectUntil < Number(trade.dueAt)) return null;
      until = Math.max(until ?? 0, protection.protectUntil);
    } else if (protection.state === '恢复保护') return null;
  }
  return facts.effectiveDeadline === (until ?? trade.dueAt) ? { blocked, until } : null;
}

async function readFeeState<T>(ports: Ports<T>, tx: T, trade: Row, facts: Row) {
  if (!id(trade._id)) return null;
  const settlement = ports.fee ? await ports.fee.readSettlement(tx, trade._id) : null;
  if (trade.pendingFeeId != null) {
    if (!ports.fee || !id(trade.pendingFeeId) || facts.feeState !== 'pending') return null;
    const fee = await ports.fee.readFee(tx, trade.pendingFeeId);
    if (!row(fee) || fee._id !== trade.pendingFeeId || fee.tradeId !== trade._id || fee.state !== 'pending'
      || !positive(fee.version)) return null;
  }
  if (settlement === null) return facts.feeState === 'none' && trade.pendingFeeId == null && trade.feeObjectionId == null ? '待定' : null;
  if (!row(settlement) || settlement._id !== trade._id || settlement.tradeId !== trade._id || settlement.termsId !== trade.termsId) return null;
  const state = settlementProjection(settlement)?.state;
  if (!state || (trade.feeObjectionId != null) !== (state === '异议中')
    || (trade.pendingFeeId != null) !== (state === '待确认') || (facts.feeState !== 'pending' && facts.feeState !== state)) return null;
  return state;
}

export async function readRepairTradeDetail<T>(ports: Ports<T>, query: Query): Promise<CommandResult<RepairTradeDetail>> {
  const { tradeId, requestId } = query;
  const denied = { status: 'rejected', requestId, error: { category: 'forbidden', code: 'TRADE_NOT_VISIBLE', requestId } } as const;
  return ports.runAtomic(async tx => {
    const viewer = await ports.resolveAccount(tx);
    if (!viewer) return denied;
    const binding = await readRepairTradeBinding(ports, tx, tradeId, viewer);
    if (!binding) return denied;
    const { trade, terms, selected, publisher, applicant } = binding;
    const now = ports.nowMilliseconds();
    if (!time(now) || !time(trade.confirmedAt) || trade.confirmedAt > now || !time(trade.dueAt) || trade.confirmedAt >= trade.dueAt
      || !time(terms.startAt) || terms.startAt <= trade.confirmedAt || (trade.endedAt != null
        && (!time(trade.endedAt) || trade.endedAt < trade.confirmedAt || trade.endedAt > now))
      || !id(trade.applicationRevisionId) || trade.policyAcknowledgedBy !== applicant
      || !time(trade.policyAcknowledgedAt) || trade.policyAcknowledgedAt > trade.confirmedAt
      || terms.policyAcknowledgedBy !== applicant || terms.policyAcknowledgedAt !== trade.policyAcknowledgedAt) return denied;
    const revision = await ports.readApplicationRevision(tx, trade.applicationRevisionId);
    if (!matchesRepairApplicationRevision(selected, revision, ports.sha256) || revision.action === 'withdraw'
      || revision.policyAcknowledgedBy !== applicant || revision.policyAcknowledgedAt !== trade.policyAcknowledgedAt
      || revision.acknowledgedPolicyId !== trade.policyId) return denied;
    const facts = await ports.readLifecycle(tx, tradeId);
    if (!row(facts) || facts.complete !== true || facts.tradeId !== tradeId || facts.tradeVersion !== trade.version
      || facts.termsId !== trade.termsId || (facts.pendingChangeId !== null && !id(facts.pendingChangeId)) || !time(facts.effectiveDeadline)
      || ['pendingCancelId', 'pendingExtensionId', 'openObjectionId', 'feeObjectionId', 'pendingFeeId']
        .some(field => (trade[field] ?? null) !== (facts[field] ?? null))
      || (trade.pendingChangeId != null && facts.pendingChangeId !== trade.pendingChangeId)) return denied;
    const changes = await readTradeChanges(ports, tx, trade, facts, viewer, now);
    const objections = await readObjections(ports, tx, trade, viewer, now);
    const protection = await readProtection(ports, tx, trade, facts, now);
    const feeState = await readFeeState(ports, tx, trade, facts);
    if (!protection) return denied;
    const value = projectRepairTrade({
      trade: { tradeId, version: trade.version, roundId: trade.roundId, kind: '维修', side: viewer === publisher ? '发布方' : '相对方',
        state: protection.blocked ? '故障暂停' : trade.state, termsId: trade.termsId, dueAt: trade.dueAt, endedAt: trade.endedAt ?? undefined },
      terms: { termsId: terms._id, revision: terms.revision, content: terms.content, startAt: terms.startAt, dueAt: terms.dueAt,
        serviceFeeFen: terms.serviceFeeFen },
      changes, objections, protectionUntil: protection.until, feeState, actions: ['trade.get'],
    }, tradeId);
    return value ? { status: 'succeeded', requestId, value } : denied;
  });
}
