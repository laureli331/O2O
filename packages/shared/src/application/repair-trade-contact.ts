import { createPrivateAddressBookTaskSnapshot, parsePrivateAddressBookEntryDraft, validatePrivateAddressBookPhone } from '../contracts/private-address-book';
import { parseRepairContactQuery } from '../contracts/repair-public-command';
import type { SelectionAccessScope } from '../contracts/selection-effects';
import type { CommandResult } from '../contracts/result';

export interface RepairContactPorts<T> {
  /** Account metadata is separate from the private value and is checked first. */
  readonly readContactVersion: (tx: T, accountId: string) => Promise<unknown>;
  readonly readVerifiedContact: (tx: T, accountId: string, fields: { phone: boolean; wechatHandle: boolean }) => Promise<unknown>;
  readonly readObjection: (tx: T, objectionId: string, viewerId: string) => Promise<unknown>;
  readonly readGrant: (tx: T, tradeId: string, viewerId: string, scope: SelectionAccessScope) => Promise<unknown>;
  readonly readDemandPrivate: (tx: T, revisionId: string) => Promise<unknown>;
}

export interface RepairAuthorization {
  readonly publisherContactVersion: number;
  readonly applicantContactVersion: number;
  readonly initialSourceId?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

export function preservesRepairTermsSource(original: Record<string, unknown>, current: Record<string, unknown>) {
  return ['tradeId', 'demandId', 'demandRevisionId', 'startAt', 'dueAt', 'initialSourceId', 'policyId', 'rateBps',
    'capFen', 'policyAcknowledgedBy', 'policyAcknowledgedAt', 'serviceFeeFen', 'saleFen', 'advanceAllowed', 'advanceLimitFen']
    .every(field => current[field] === original[field])
    && ['address', 'serviceAddress', 'pickup', 'destination'].every(field => current[field] === undefined && original[field] === undefined);
}

/** Later candidate terms may change only content and must anchor to the immutable selection terms. */
export async function hasVerifiedRepairTermsRevision<T>(tx: T, trade: Record<string, unknown>, terms: Record<string, unknown>,
  readTerms: (tx: T, id: string) => Promise<unknown>) {
  if (terms.revision === 1) return terms.version === 1 && (trade.initialTermsId === undefined || trade.initialTermsId === terms._id);
  if (!positive(terms.revision) || terms.version !== 1 || !id(terms.changeId) || !id(trade.initialTermsId)
    || trade.initialTermsId === terms._id || terms.initialTermsId !== trade.initialTermsId) return false;
  const original = await readTerms(tx, trade.initialTermsId);
  return record(original) && original._id === trade.initialTermsId && original.version === 1 && original.revision === 1
    && preservesRepairTermsSource(original, terms);
}

export function contactVersion(row: unknown, accountId: string) {
  return record(row) && row.accountId === accountId && row.active === true && row.phoneVerification === 'verified'
    && positive(row.contactVersion) ? row.contactVersion : null;
}

function privateSnapshot(row: unknown, revisionId: string, publisher: string) {
  if (!record(row) || row._id !== revisionId || row.revisionId !== revisionId || row.accountId !== publisher || row.version !== 1) return null;
  if (row.detailAddress === null && !Object.hasOwn(row, 'serviceAddress')) return { address: undefined };
  if (Object.hasOwn(row, 'detailAddress') || !record(row.serviceAddress) || Object.hasOwn(row.serviceAddress, 'remark')) return null;
  const parsed = parsePrivateAddressBookEntryDraft(row.serviceAddress);
  return parsed.ok ? { address: createPrivateAddressBookTaskSnapshot(parsed.value) } : null;
}

export async function prepareRepairAuthorization<T>(ports: RepairContactPorts<T>, tx: T, publisher: string, applicant: string,
  revisionId: string): Promise<RepairAuthorization> {
  const publisherContactVersion = contactVersion(await ports.readContactVersion(tx, publisher), publisher);
  const applicantContactVersion = contactVersion(await ports.readContactVersion(tx, applicant), applicant);
  const snapshot = privateSnapshot(await ports.readDemandPrivate(tx, revisionId), revisionId, publisher);
  if (!publisherContactVersion || !applicantContactVersion || !snapshot) throw new Error('REPAIR_AUTHORIZATION_UNCONFIRMED');
  return { publisherContactVersion, applicantContactVersion, ...(snapshot.address ? { initialSourceId: revisionId } : {}) };
}

type ContactQuery = NonNullable<ReturnType<typeof parseRepairContactQuery>>;
export interface ContactReadPorts<T> extends RepairContactPorts<T> {
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly nowMilliseconds: () => number;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readDemand: (tx: T, id: string) => Promise<unknown>;
  readonly readRound: (tx: T, id: string) => Promise<unknown>;
  readonly readApplication: (tx: T, id: string) => Promise<unknown>;
  readonly readTerms: (tx: T, id: string) => Promise<unknown>;
}

/** A delivery objection limits disclosure to current, explicitly needed fields. A fee objection grants nothing. */
export async function permittedFields<T>(ports: ContactReadPorts<T>, tx: T, trade: Record<string, unknown>, viewer: string, now: number): Promise<readonly unknown[] | null> {
  if (!positive(trade.dueAt) || !positive(trade.confirmedAt) || trade.confirmedAt > now || trade.confirmedAt >= trade.dueAt) return null;
  if (trade.openObjectionId === undefined) return now <= trade.dueAt ? ['phone', 'wechatHandle', 'serviceAddress'] : null;
  if (!id(trade.openObjectionId)) return null;
  const objection = await ports.readObjection(tx, trade.openObjectionId, viewer);
  if (!record(objection) || objection._id !== trade.openObjectionId || objection.tradeId !== trade._id || objection.kind !== 'delivery'
    || (objection.state !== 'active' && objection.state !== 'releasing') || objection.resolvedAt != null
    || (objection.openedBy !== trade.publisherAccountId && objection.openedBy !== trade.applicantAccountId)
    || !positive(objection.receivedAt) || objection.receivedAt < trade.confirmedAt || objection.receivedAt > now
    || objection.effectiveDeadline !== trade.dueAt || objection.receivedAt > trade.dueAt
    || objection.viewerId !== viewer || !Array.isArray(objection.neededFields)) return null;
  return objection.neededFields;
}

/** Resolve the selected repair, its immutable source and both parties from server records. */
export async function readRepairTradeBinding<T>(ports: ContactReadPorts<T>, tx: T, tradeId: string, viewer: string, routeVersionedErrand = false) {
  const trade = await ports.readTrade(tx, tradeId);
  if (!record(trade) || trade._id !== tradeId || !id(trade.objectId) || !positive(trade.round) || !id(trade.publisherAccountId)
    || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
    || (viewer !== trade.publisherAccountId && viewer !== trade.applicantAccountId)) return null;
  const publisher = trade.publisherAccountId;
  const applicant = trade.applicantAccountId;
  const demand = await ports.readDemand(tx, trade.objectId);
  if (!record(demand) || demand._id !== trade.objectId || demand.ownerAccountId !== publisher || demand.round !== trade.round) return null;
  if (demand.kind === 'errand' && demand.status === 'selected' && (routeVersionedErrand
    || (trade.contactAccessVersion === undefined && trade.roundId === undefined && trade.demandRevisionId === undefined))) return undefined;
  if (demand.kind !== 'repair' || demand.status !== 'selected' || trade.contactAccessVersion !== 1
    || !id(trade.termsId) || !id(trade.policyId) || !id(trade.roundId) || !id(trade.demandRevisionId) || !id(trade.applicationId)
    || !id(trade.applicationRevisionId) || !positive(trade.applicationVersion) || !positive(trade.version)
    || demand.activeRevisionId !== trade.demandRevisionId || demand.currentRoundId !== trade.roundId) return null;
  const terms = await ports.readTerms(tx, trade.termsId);
  if (!record(terms) || terms._id !== trade.termsId || terms.tradeId !== tradeId || terms.demandId !== trade.objectId
    || terms.demandRevisionId !== trade.demandRevisionId || terms.dueAt !== trade.dueAt
    || terms.policyId !== trade.policyId || (terms.initialSourceId !== undefined && terms.initialSourceId !== trade.demandRevisionId)
    || terms.address !== undefined || terms.serviceAddress !== undefined
    || !await hasVerifiedRepairTermsRevision(tx, trade, terms, ports.readTerms)) return null;
  const round = await ports.readRound(tx, trade.roundId);
  if (!record(round) || round._id !== trade.roundId || round.demandId !== trade.objectId || round.revisionId !== trade.demandRevisionId
    || round.roundNo !== trade.round || round.state !== 'selected' || round.selectedApplicationId !== trade.applicationId) return null;
  const selected = await ports.readApplication(tx, trade.applicationId);
  if (!record(selected) || selected._id !== trade.applicationId || selected.objectId !== trade.objectId || selected.roundId !== trade.roundId
    || selected.acceptedDemandRevisionId !== trade.demandRevisionId || selected.applicantAccountId !== applicant
    || selected.status !== 'selected' || selected.activeRevisionId !== trade.applicationRevisionId || selected.version !== trade.applicationVersion) return null;
  return { trade, demand, terms, publisher, applicant, selected, demandRevisionId: trade.demandRevisionId };
}

export async function selectedRepairTrade<T>(ports: ContactReadPorts<T>, tx: T, tradeId: string, viewer: string, allowEndedProofBinding = false, routeVersionedErrand = false) {
  const binding = await readRepairTradeBinding(ports, tx, tradeId, viewer, routeVersionedErrand);
  if (!binding) return binding;
  const { trade } = binding;
  const lifecycle = allowEndedProofBinding ? trade.state === 'ended' && positive(trade.endedAt)
    && (trade.firstFeeAtEnd === 'unknown' || trade.firstFeeAtEnd === 'pending') : trade.state === 'active' && trade.endedAt == null;
  return lifecycle ? binding : null;
}

/** Read only the active trade and its currently authorized projection. Never read an old result or replay plaintext. */
export function readRepairTradeContact<T>(ports: ContactReadPorts<T>, q: ContactQuery): Promise<CommandResult<unknown> | undefined> {
  const denied = { status: 'rejected', requestId: q.requestId,
    error: { category: 'forbidden', code: 'GRANT_EXPIRED', requestId: q.requestId } } as const;
  return ports.runAtomic(async tx => {
    const viewer = await ports.resolveAccount(tx);
    if (!viewer) return denied;
    const current = await selectedRepairTrade(ports, tx, q.tradeId, viewer, false, true);
    if (current === undefined) return undefined;
    if (!current) return denied;
    const { trade, demand, publisher, applicant, terms } = current;
    if (q.scope === 'fulfillment-address' && viewer !== applicant) return denied;
    const subject = viewer === publisher ? applicant : publisher;
    const now = ports.nowMilliseconds();
    const grant = await ports.readGrant(tx, q.tradeId, viewer, q.scope);
    if (!positive(now) || !record(grant) || grant.tradeId !== q.tradeId || grant.objectId !== trade.objectId
      || grant.round !== trade.round || grant.viewerId !== viewer || grant.subjectId !== subject || grant.scope !== q.scope
      || grant.state !== 'active' || grant.revokedAt != null || grant.grantedAtMs !== trade.confirmedAt
      || !positive(grant.sourceVersion) || grant.sourceVersion !== demand.version
      || !positive(grant.contactVersion) || (grant.expiresAt != null && (!positive(grant.expiresAt) || now >= grant.expiresAt))) return denied;
    if (q.scope === 'fulfillment-address' && (terms.initialSourceId !== trade.demandRevisionId
      || grant.initialSourceId !== terms.initialSourceId)) return denied;
    const fields = await permittedFields(ports, tx, trade, viewer, now);
    if (!fields || !contactVersion(await ports.readContactVersion(tx, viewer), viewer)
      || contactVersion(await ports.readContactVersion(tx, subject), subject) !== grant.contactVersion) return denied;
    if (q.scope === 'fulfillment-address') {
      if (!fields.includes('serviceAddress')) return denied;
      const snapshot = privateSnapshot(await ports.readDemandPrivate(tx, current.demandRevisionId), current.demandRevisionId, publisher);
      return snapshot?.address ? { status: 'succeeded', requestId: q.requestId, value: { serviceAddress: snapshot.address } } : denied;
    }
    const requested = { phone: fields.includes('phone'), wechatHandle: fields.includes('wechatHandle') };
    if (!requested.phone && !requested.wechatHandle) return denied;
    const contact = await ports.readVerifiedContact(tx, subject, requested);
    if (!record(contact) || contact.accountId !== subject || contact.contactVersion !== grant.contactVersion
      || !positive(contact.phoneVerifiedAt) || contact.phoneVerifiedAt > now || (requested.phone && !validatePrivateAddressBookPhone(contact.phone).ok)
      || (requested.wechatHandle && contact.wechatHandle !== undefined && (!id(contact.wechatHandle) || Array.from(contact.wechatHandle).length > 50))) return denied;
    const value = { ...(requested.phone ? { phone: contact.phone } : {}),
      ...(requested.wechatHandle && contact.wechatHandle !== undefined ? { wechatHandle: contact.wechatHandle } : {}) };
    return Object.keys(value).length ? { status: 'succeeded', requestId: q.requestId, value } : denied;
  });
}
