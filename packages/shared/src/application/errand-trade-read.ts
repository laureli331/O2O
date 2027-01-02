import { isCnyFen } from '../contracts/money';
import { ERRAND_TASK_TYPES } from '../contracts/errand-request-publication';
import { parsePrivateAddressBookEntryDraft, validatePrivateAddressBookPhone } from '../contracts/private-address-book';
import type { parseRepairContactQuery, parseRepairTradeQuery } from '../contracts/repair-public-command';
import { errandRoundId, matchesRepairApplicationRevision } from './repair-application-version';
import { contactVersion, permittedFields, type ContactReadPorts } from './repair-trade-contact';
import { projectRepairTrade, projectRepairTradeCard, readTradeChanges } from './repair-trade-detail';
import type { RepairLifecycleFacts } from './repair-lifecycle';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Ports<T> = ContactReadPorts<T> & Pick<RepairPublicGatewayPorts<T>, 'sha256' | 'readApplicationRevision'> & {
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  readonly lifecycle?: Pick<RepairLifecycleFacts<T>, 'readLifecycle' | 'readChange'>;
};
type BindingPorts<T> = Pick<RepairPublicGatewayPorts<T>, 'readTrade' | 'readDemand' | 'readRound' | 'readTerms' |
  'readApplication' | 'readApplicationRevision' | 'sha256' | 'nowMilliseconds'> & {
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
};
type Row = Record<string, unknown>;
function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }

/** Versioned local selections only. Legacy rows cannot establish the required bindings. */
export async function readErrandTradeBinding<T>(p: BindingPorts<T>, tx: T, tradeId: string, viewer: string,
  lifecycle = false) {
  const trade = await p.readTrade(tx, tradeId);
  if (!row(trade) || trade._id !== tradeId || !id(trade.objectId) || !positive(trade.round)
    || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
    || (viewer !== trade.publisherAccountId && viewer !== trade.applicantAccountId)
    || trade.contactAccessVersion !== 1 || !id(trade.termsId) || !id(trade.policyId)
    || !id(trade.applicationId) || !id(trade.applicationRevisionId) || !positive(trade.applicationVersion)
    || !positive(trade.version) || !positive(trade.confirmedAt) || !positive(trade.dueAt)
    || !positive(p.nowMilliseconds()) || trade.confirmedAt > p.nowMilliseconds()
    || trade.confirmedAt >= trade.dueAt || trade.roundId !== errandRoundId(trade.objectId, trade.round, p.sha256)
    || trade.demandRevisionId !== trade.objectId) return null;
  const round = await p.readRound(tx, trade.roundId);
  const currentDemand = await p.readDemand(tx, trade.objectId);
  let historical: unknown = null;
  if (lifecycle && trade.state !== 'active' && row(round) && round.terminalTradeId === tradeId
    && round.terminalState === trade.state && typeof round.historicalDemandJson === 'string') {
    try { historical = JSON.parse(round.historicalDemandJson) as unknown; } catch { return null; }
  }
  const demand = historical ?? currentDemand;
  if (!row(demand) || demand._id !== trade.objectId || demand.kind !== 'errand' || demand.status !== 'selected'
    || demand.ownerAccountId !== trade.publisherAccountId || demand.round !== trade.round
    || demand.currentRoundId !== trade.roundId || demand.activeRevisionId !== trade.demandRevisionId
    || (trade.round === 1 ? demand.privateRevisionId !== undefined && demand.privateRevisionId !== trade.demandRevisionId
      : demand.privateRevisionId !== trade.roundId)
    || demand.errandApplicationKeyVersion !== 1 || !positive(demand.version)
    || !ERRAND_TASK_TYPES.some(type => type === demand.taskType)
    || !Array.isArray(demand.applicationIds) || !demand.applicationIds.includes(trade.applicationId)) return null;
  if (!row(round) || round._id !== trade.roundId || round.demandId !== trade.objectId || round.revisionId !== trade.demandRevisionId
    || round.roundNo !== trade.round || round.state !== 'selected' || round.selectedApplicationId !== trade.applicationId) return null;
  const selected = await p.readApplication(tx, trade.applicationId);
  if (!row(selected) || selected._id !== trade.applicationId || selected.objectId !== trade.objectId || selected.roundId !== trade.roundId
    || selected.acceptedDemandRevisionId !== trade.demandRevisionId || selected.applicantAccountId !== trade.applicantAccountId
    || selected.status !== 'selected' || selected.activeRevisionId !== trade.applicationRevisionId
    || selected.version !== trade.applicationVersion) return null;
  const revision = await p.readApplicationRevision(tx, trade.applicationRevisionId);
  if (!matchesRepairApplicationRevision(selected, revision, p.sha256) || revision.action !== 'ackPolicy'
    || revision.acknowledgedPolicyId !== trade.policyId || revision.policyAcknowledgedBy !== trade.applicantAccountId
    || !positive(revision.policyAcknowledgedAt) || revision.policyAcknowledgedAt > trade.confirmedAt
    || trade.policyAcknowledgedBy !== trade.applicantAccountId || trade.policyAcknowledgedAt !== revision.policyAcknowledgedAt) return null;
  const terms = await p.readTerms(tx, trade.termsId);
  if (!row(terms) || terms._id !== trade.termsId || terms.tradeId !== tradeId || terms.demandId !== trade.objectId
    || terms.demandRevisionId !== trade.demandRevisionId || terms.policyId !== trade.policyId
    || terms.revision !== 1 || terms.version !== 1 || !row(trade.commissionTerms)
    || !positive(trade.commissionTerms.rateBasisPoints) || terms.rateBps !== trade.commissionTerms.rateBasisPoints
    || trade.commissionTerms.capFen !== null || terms.capFen !== trade.commissionTerms.capFen
    || terms.policyAcknowledgedBy !== trade.applicantAccountId || terms.policyAcknowledgedAt !== revision.policyAcknowledgedAt
    || !positive(terms.startAt) || terms.startAt !== demand.serviceStartsAtEpochMs || terms.dueAt !== trade.dueAt
    || terms.dueAt !== demand.serviceExpiresAtEpochMs || terms.startAt >= terms.dueAt
    || !id(terms.content) || terms.content !== demand.description || !isCnyFen(terms.serviceFeeFen)
    || terms.serviceFeeFen !== demand.serviceFeeFen || terms.serviceFeeFen !== selected.acceptedServiceFeeFen
    || typeof terms.advanceAllowed !== 'boolean' || (terms.advanceAllowed
      ? !isCnyFen(terms.advanceLimitFen) || terms.advanceLimitFen <= 0 : terms.advanceLimitFen !== null)) return null;
  const privateApplication = await p.readPrivate(tx, trade.applicationRevisionId);
  if (!row(privateApplication) || privateApplication._id !== trade.applicationRevisionId
    || privateApplication.revisionId !== trade.applicationRevisionId || privateApplication.applicationId !== trade.applicationId
    || privateApplication.accountId !== trade.applicantAccountId || privateApplication.version !== 1
    || privateApplication.acceptedServiceFeeFen !== terms.serviceFeeFen || !row(privateApplication.advanceTerms)
    || privateApplication.advanceTerms.willingToAdvance !== terms.advanceAllowed
    || privateApplication.advanceTerms.advanceLimitFen !== terms.advanceLimitFen) return null;
  // Changed terms require a separate verified revision.
  if ((!lifecycle && (trade.state !== 'active' || trade.endedAt != null
    || ['pendingChangeId', 'pendingCancelId', 'pendingExtensionId', 'openObjectionId', 'feeObjectionId', 'pendingFeeId']
      .some(k => trade[k] != null) || (Array.isArray(trade.activeProtectionIds) && trade.activeProtectionIds.length)))
    || (lifecycle && (trade.state === 'active' ? trade.endedAt != null
      : (trade.state !== 'ended' && trade.state !== 'cancelled') || !positive(trade.endedAt)
        || trade.endedAt < trade.confirmedAt || trade.endedAt > p.nowMilliseconds()
        || !positive(trade.terminalVersion) || trade.terminalVersion > trade.version))) return null;
  return { trade, demand, terms, selected, publisher: trade.publisherAccountId, applicant: trade.applicantAccountId };
}

async function errandChanges<T>(p: Ports<T>, tx: T, trade: Row, viewer: string) {
  if (['openObjectionId', 'feeObjectionId', 'pendingFeeId', 'pendingChangeId'].some(k => trade[k] != null)
    || (Array.isArray(trade.activeProtectionIds) && trade.activeProtectionIds.length)) return null;
  if (trade.state !== 'active') return [];
  if (!p.lifecycle) return trade.pendingCancelId == null && trade.pendingExtensionId == null ? [] : null;
  const facts = await p.lifecycle.readLifecycle(tx, String(trade._id));
  if (!row(facts) || facts.complete !== true || facts.tradeId !== trade._id || facts.tradeVersion !== trade.version
    || facts.termsId !== trade.termsId || facts.protected !== false || facts.effectiveDeadline !== trade.dueAt
    || facts.feeState !== 'none' || ['pendingCancelId', 'pendingExtensionId', 'openObjectionId', 'feeObjectionId', 'pendingFeeId']
      .some(k => (facts[k] ?? null) !== (trade[k] ?? null))) return null;
  return readTradeChanges(p.lifecycle, tx, trade, facts, viewer, p.nowMilliseconds());
}

export function errandTradeCard(binding: NonNullable<Awaited<ReturnType<typeof readErrandTradeBinding>>>, viewer: string) {
  const { trade, publisher } = binding;
  return projectRepairTradeCard({ tradeId: trade._id, version: trade.version, roundId: trade.roundId, kind: '跑腿',
    side: viewer === publisher ? '发布方' : '相对方', state: trade.state, termsId: trade.termsId, dueAt: trade.dueAt,
    endedAt: trade.endedAt ?? undefined });
}

export async function readErrandTradeDetail<T>(p: Ports<T>, q: NonNullable<ReturnType<typeof parseRepairTradeQuery>>) {
  return p.runAtomic(async tx => {
    const viewer = await p.resolveAccount(tx);
    const binding = viewer ? await readErrandTradeBinding(p, tx, q.tradeId, viewer, true) : null;
    const card = binding && viewer ? errandTradeCard(binding, viewer) : null;
    const terms = binding?.terms;
    const changes = binding && viewer ? await errandChanges(p, tx, binding.trade, viewer) : null;
    const value = changes && card && terms ? projectRepairTrade({ trade: card, terms: { ...terms, termsId: terms._id },
      changes, objections: [], feeState: '待定', actions: ['trade.get'] }, q.tradeId) : null;
    return value ? { status: 'succeeded', requestId: q.requestId, value } as const
      : { status: 'rejected', requestId: q.requestId, error: { category: 'forbidden', code: 'TRADE_NOT_VISIBLE', requestId: q.requestId } } as const;
  });
}

export async function readErrandTradeContact<T>(p: Ports<T>, q: NonNullable<ReturnType<typeof parseRepairContactQuery>>) {
  const denied = { status: 'rejected', requestId: q.requestId, error: { category: 'forbidden', code: 'GRANT_EXPIRED', requestId: q.requestId } } as const;
  return p.runAtomic(async tx => {
    const viewer = await p.resolveAccount(tx);
    const b = viewer ? await readErrandTradeBinding(p, tx, q.tradeId, viewer, true) : null;
    if (!viewer || !b || b.trade.state !== 'active' || (q.scope === 'fulfillment-address' && viewer !== b.applicant)) return denied;
    if (!await errandChanges(p, tx, b.trade, viewer)) return denied;
    const subject = viewer === b.publisher ? b.applicant : b.publisher;
    const now = p.nowMilliseconds();
    const grant = await p.readGrant(tx, q.tradeId, viewer, q.scope);
    if (!positive(now) || now > Number(b.trade.dueAt) || !row(grant) || grant.tradeId !== q.tradeId
      || grant.objectId !== b.trade.objectId || grant.round !== b.trade.round || grant.viewerId !== viewer
      || grant.subjectId !== subject || grant.scope !== q.scope || grant.state !== 'active' || grant.revokedAt != null
      || grant.grantedAtMs !== b.trade.confirmedAt || grant.sourceVersion !== b.demand.version
      || !positive(grant.contactVersion) || (grant.expiresAt != null && (!positive(grant.expiresAt) || now >= grant.expiresAt))
      || !contactVersion(await p.readContactVersion(tx, viewer), viewer)
      || contactVersion(await p.readContactVersion(tx, subject), subject) !== grant.contactVersion) return denied;
    if (q.scope === 'fulfillment-address') {
      const privateId = b.trade.round === 1 ? b.trade.demandRevisionId : b.demand.privateRevisionId;
      if (!id(privateId) || (b.trade.round === 1 ? privateId !== b.trade.demandRevisionId : privateId !== b.trade.roundId)) return denied;
      const source = await p.readDemandPrivate(tx, privateId);
      if (!row(source) || source._id !== privateId || (privateId === b.trade.roundId && source.roundId !== b.trade.roundId) || source.accountId !== b.publisher
        || !Array.isArray(source.attachmentAssetIds) || source.attachmentAssetIds.length !== 0) return denied;
      const destination = parsePrivateAddressBookEntryDraft(source.destination);
      const buy = b.demand.taskType === '代买日用品/菜/饭';
      const pickup = buy ? undefined : parsePrivateAddressBookEntryDraft(source.pickup);
      if (!destination.ok || (buy ? source.pickup !== undefined || !id(source.purchaseDescription) || !isCnyFen(source.goodsEstimateFen)
        || source.goodsEstimateFen <= 0 : !pickup?.ok)) return denied;
      const project = (a: typeof destination.value) => ({ contact: a.contact, phone: a.phone, community: a.community, detailAddress: a.detailAddress });
      return { status: 'succeeded', requestId: q.requestId, value: { destination: project(destination.value),
        ...(pickup?.ok ? { pickup: project(pickup.value) } : {}) } } as const;
    }
    const fields = await permittedFields(p, tx, b.trade, viewer, now);
    if (!fields) return denied;
    const requested = { phone: fields.includes('phone'), wechatHandle: fields.includes('wechatHandle') };
    if (!requested.phone && !requested.wechatHandle) return denied;
    const contact = await p.readVerifiedContact(tx, subject, requested);
    if (!row(contact) || contact.accountId !== subject || contact.contactVersion !== grant.contactVersion
      || !positive(contact.phoneVerifiedAt) || contact.phoneVerifiedAt > now
      || (requested.phone && !validatePrivateAddressBookPhone(contact.phone).ok)
      || (requested.wechatHandle && contact.wechatHandle !== undefined && (!id(contact.wechatHandle) || Array.from(contact.wechatHandle).length > 50))) return denied;
    const value = { ...(requested.phone ? { phone: contact.phone } : {}),
      ...(requested.wechatHandle && contact.wechatHandle !== undefined ? { wechatHandle: contact.wechatHandle } : {}) };
    return Object.keys(value).length ? { status: 'succeeded', requestId: q.requestId, value } as const : denied;
  });
}
