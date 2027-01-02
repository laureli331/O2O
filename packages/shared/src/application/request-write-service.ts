import { parseNewWorkRequestCommand, type NewWorkRequestCommand } from './run-new-qualified-request-command';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts, type VerifiedWechatIdentity } from './resolve-account-identity';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import type { PrivateAddressBookTaskSnapshot } from '../contracts/private-address-book';
import { readCurrentRepairVersion, repairVersionId, verifiedRepairFacts, type RepairVersionPorts } from './repair-request-version';
import { matchesRepairApplicationRevision, repairApplicationId, repairApplicationRevisionId, errandApplicationId, errandRoundId,
  type RepairApplicationVersionPorts } from './repair-application-version';

/** Selection-compatible public demand projection. Collection names remain adapter-owned candidates. */
export interface RequestWritePublicDemand {
  readonly _id: string;
  readonly kind: 'repair' | 'errand';
  readonly status: 'open';
  readonly round: number;
  readonly version: number;
  readonly timeVersion: number;
  readonly serviceStartsAtEpochMs: number;
  readonly serviceExpiresAtEpochMs: number;
  readonly serviceFeeFen?: number;
  readonly title?: string; readonly description?: string; readonly taskType?: string; readonly community?: string;
  readonly landmark?: string;
  readonly communityId?: string; readonly categoryId?: string;
  readonly ownerAccountId: string;
  readonly applicationIds: readonly string[];
  readonly activeRevisionId?: string;
  readonly currentRoundId?: string;
  readonly repairApplicationKeyVersion?: 1;
  readonly errandApplicationKeyVersion?: 1;
}

export type RequestWriteProjection = { readonly kind: 'publication' | 'application'; readonly resultId: string };

/** Read the original result without claiming controls or repeating a write. */
export async function queryNewRequestCommand<T>(input: unknown, ports: Pick<ResolveAccountIdentityPorts, 'expectedWechatAppId' | 'readVerifiedWechatIdentity'> & {
  readonly runReadOnly: <R>(work: (view: T) => Promise<R>) => Promise<R>;
  readonly findBindingsForRead: (view: T, identity: VerifiedWechatIdentity) => Promise<unknown>;
  readonly readIdempotency: (view: T, id: string) => Promise<unknown>;
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
}) {
  const parsed = parseNewWorkRequestCommand(input);
  if (parsed.kind === 'invalid-command') return parsed;
  return ports.runReadOnly(async (view) => {
    const identity = await resolveAccountIdentity({ expectedWechatAppId: ports.expectedWechatAppId,
      readVerifiedWechatIdentity: ports.readVerifiedWechatIdentity, findWechatAccountBindings: (principal) => ports.findBindingsForRead(view, principal) });
    if (identity.kind !== 'resolved') return { kind: 'forbidden' } as const;
    const command = parsed.value.command;
    const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([identity.accountId, command.objectId]),
      operation: command.operation, operationKey: command.operationKey }, ports.sha256Utf8Hex);
    const digest = ports.sha256Utf8Hex(stableJson(normalizeCommand(parsed)));
    if (!claim.ok || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('REQUEST_WRITE_INVALID_IDEMPOTENCY_KEY');
    const prior = await ports.readIdempotency(view, claim.documentId);
    if (prior === null) return { kind: 'unknown' } as const;
    if (!isRecord(prior) || prior.accountId !== identity.accountId || prior.objectId !== command.objectId
      || prior.operation !== command.operation || typeof prior.resultId !== 'string' || !prior.resultId) return { kind: 'forbidden' } as const;
    if (prior.digest !== digest && !matchesLegacyExplanation(parsed, prior.digest, ports.sha256Utf8Hex)) return { kind: 'payload-mismatch' } as const;
    return { kind: 'replayed', result: { kind: command.operation.endsWith('.apply') ? 'application' : 'publication', resultId: prior.resultId } } as const;
  });
}

export interface RequestWriteTransactionPorts<T> {
  readonly repairVersions?: RepairVersionPorts<T>;
  readonly repairApplications?: RepairApplicationVersionPorts<T>;
  readonly readDemand: (transaction: T, objectId: string) => Promise<unknown>;
  readonly createPublicDemand: (transaction: T, record: RequestWritePublicDemand) => Promise<void>;
  readonly appendApplicationId: (transaction: T, demand: unknown, applicationId: string) => Promise<void>;
  readonly createDemandPrivate: (transaction: T, objectId: string, record: object) => Promise<void>;
  readonly createApplication: (transaction: T, applicationId: string, record: object) => Promise<void>;
  readonly createApplicationPrivate: (transaction: T, applicationId: string, record: object) => Promise<void>;
  readonly readIdempotency: (transaction: T, commandId: string) => Promise<unknown>;
  readonly createIdempotency: (transaction: T, commandId: string, record: object) => Promise<void>;
  readonly nowMilliseconds: () => number;
  readonly nowEpochMilliseconds: () => number;
  readonly toEpochMilliseconds: (dateTime: string) => number;
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
}

/** Persistence primitive for the trusted-host write entrypoint; adapters must use create-only writes in one transaction. */
export async function persistNewRequestCommand<T>(
  transaction: T,
  accountId: string,
  parsed: NewWorkRequestCommand,
  ports: RequestWriteTransactionPorts<T>,
  serviceAddress?: PrivateAddressBookTaskSnapshot,
): Promise<RequestWriteProjection> {
  if (serviceAddress && (parsed.kind !== 'repair-publication' || parsed.value.privateDetailAddress !== undefined
    || parsed.value.publicText.community !== serviceAddress.community)) {
    throw new Error('REQUEST_WRITE_INVALID_SERVICE_ADDRESS');
  }
  const envelope = parsed.value.command;
  const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, envelope.objectId]), operation: envelope.operation,
    operationKey: envelope.operationKey }, ports.sha256Utf8Hex);
  if (!claim.ok) throw new Error('REQUEST_WRITE_INVALID_IDEMPOTENCY_KEY');
  const key = claim.documentId;
  const normalized = normalizeCommand(parsed);
  const digest = ports.sha256Utf8Hex(stableJson(serviceAddress ? { ...normalized, serviceAddress } : normalized));
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('REQUEST_WRITE_INVALID_DIGEST');
  const prior = await ports.readIdempotency(transaction, key);
  if (prior !== null) {
    if (!isRecord(prior) || prior.accountId !== accountId || prior.operation !== envelope.operation
      || prior.objectId !== envelope.objectId || typeof prior.resultId !== 'string'
      || (prior.digest !== digest && !matchesLegacyExplanation(parsed, prior.digest, ports.sha256Utf8Hex))) {
      throw new Error('REQUEST_WRITE_IDEMPOTENCY_CONFLICT');
    }
    return { kind: envelope.operation.endsWith('.apply') ? 'application' : 'publication', resultId: prior.resultId };
  }
  if (parsed.kind === 'application') {
    const applicationPlan = parsed.value;
    const command = applicationPlan.command;
    const demand = await ports.readDemand(transaction, command.objectId);
    const now = ports.nowEpochMilliseconds();
    if (!isRecord(demand) || demand._id !== command.objectId || demand.status !== 'open'
      || demand.version !== command.expectedVersion || demand.kind !== applicationPlan.kind || demand.ownerAccountId === accountId
      || !positive(demand.round) || !positive(demand.timeVersion) || !positive(demand.serviceStartsAtEpochMs)
      || !positive(demand.serviceExpiresAtEpochMs) || demand.serviceStartsAtEpochMs <= now || demand.serviceExpiresAtEpochMs <= now
      || command.payload.acceptedTimeVersion !== demand.timeVersion) throw new Error('REQUEST_WRITE_DEMAND_STALE');
    if (applicationPlan.kind === 'errand' && applicationPlan.acceptedServiceFeeFen !== demand.serviceFeeFen) throw new Error('REQUEST_WRITE_TERMS_MISMATCH');
    const repairVersion = applicationPlan.kind === 'repair' && ports.repairVersions
      ? await readCurrentRepairVersion(transaction, demand, ports.repairVersions) : null;
    if (applicationPlan.kind === 'repair' && !repairVersion) throw new Error('REQUEST_WRITE_REPAIR_VERSION_REQUIRED');
    if (applicationPlan.kind === 'repair') {
      if (!repairVersion || !ports.repairApplications || demand.repairApplicationKeyVersion !== 1
        || !Array.isArray(demand.applicationIds) || demand.applicationIds.some((id) =>
          typeof id !== 'string' || !/^repair_app_v1_[a-f0-9]{64}$/.test(id))
        || new Set(demand.applicationIds).size !== demand.applicationIds.length) {
        throw new Error('REQUEST_WRITE_REPAIR_APPLICATION_VERSION_REQUIRED');
      }
      const roundId = String(repairVersion.round._id);
      const applicationId = repairApplicationId(roundId, accountId, ports.sha256Utf8Hex);
      const previous = await ports.repairApplications.readApplication(transaction, applicationId);
      const exists = previous !== null;
      if (exists !== demand.applicationIds.includes(applicationId)) throw new Error('REQUEST_WRITE_REPAIR_APPLICATION_LEGACY');
      let revisionNumber = 1;
      let mainVersion = 1;
      if (exists) {
        if (!isRecord(previous) || previous._id !== applicationId || previous.objectId !== command.objectId
          || previous.roundId !== roundId || previous.applicantAccountId !== accountId || previous.status !== 'withdrawn'
          || !positive(previous.version) || previous.version >= Number.MAX_SAFE_INTEGER) {
          throw new Error('REQUEST_WRITE_REPAIR_APPLICATION_EXISTS');
        }
        const priorRevision = typeof previous.activeRevisionId === 'string'
          ? await ports.repairApplications.readRevision(transaction, previous.activeRevisionId) : null;
        if (!matchesRepairApplicationRevision(previous, priorRevision, ports.sha256Utf8Hex)
          || priorRevision.action !== 'withdraw' || !positive(priorRevision.revision) || previous.version !== priorRevision.revision
          || priorRevision.revision >= Number.MAX_SAFE_INTEGER) throw new Error('REQUEST_WRITE_REPAIR_APPLICATION_LEGACY');
        revisionNumber = priorRevision.revision + 1;
        mainVersion = previous.version + 1;
      }
      const now = ports.nowMilliseconds();
      if (!positive(now)) throw new Error('REQUEST_WRITE_INVALID_CLOCK');
      const revisionId = repairApplicationRevisionId(applicationId, revisionNumber, ports.sha256Utf8Hex);
      const application = { objectId: command.objectId, demandId: command.objectId, round: demand.round, roundId,
        applicantAccountId: accountId, status: 'active', version: mainVersion, activeRevisionId: revisionId,
        acceptedDemandVersion: command.expectedVersion, acceptedTimeVersion: command.payload.acceptedTimeVersion,
        acceptedDemandRevisionId: repairVersion.revision._id, rankAt: now, updatedAt: now };
      await ports.repairApplications.createRevision(transaction, revisionId, { _id: revisionId, applicationId,
        revision: revisionNumber, version: 1, action: exists ? 'reapply' : 'submit',
        demandRevisionId: repairVersion.revision._id, timeVersion: command.payload.acceptedTimeVersion,
        priceVersion: repairVersion.revision.priceVersion, createdAt: now, updatedAt: now });
      await ports.createApplicationPrivate(transaction, revisionId, { accountId, applicationId, revisionId,
        explanation: command.payload.explanation ?? null, estimatedServiceFeeFen: applicationPlan.estimatedServiceFeeFen ?? null,
        version: 1, createdAt: now, updatedAt: now });
      if (exists) await ports.repairApplications.updateApplication(transaction, applicationId, application);
      else {
        await ports.createApplication(transaction, applicationId, { _id: applicationId, ...application, createdAt: now });
        await ports.appendApplicationId(transaction, demand, applicationId);
      }
      await ports.createIdempotency(transaction, key, { accountId, operation: command.operation, objectId: command.objectId,
        digest, resultId: applicationId, demandVersion: command.expectedVersion, applicationRevisionId: revisionId });
      return { kind: 'application', resultId: applicationId };
    }
    if (applicationPlan.kind === 'errand') {
      if (!ports.repairApplications || demand.errandApplicationKeyVersion !== 1
        || !Array.isArray(demand.applicationIds) || demand.applicationIds.some((id) =>
          typeof id !== 'string' || !/^errand_app_v1_[a-f0-9]{64}$/.test(id))
        || new Set(demand.applicationIds).size !== demand.applicationIds.length) throw new Error('REQUEST_WRITE_ERRAND_APPLICATION_LEGACY');
      const roundId = errandRoundId(command.objectId, demand.round, ports.sha256Utf8Hex);
      const applicationId = errandApplicationId(roundId, accountId, ports.sha256Utf8Hex);
      const previous = await ports.repairApplications.readApplication(transaction, applicationId);
      const exists = previous !== null;
      if (exists !== demand.applicationIds.includes(applicationId)) throw new Error('REQUEST_WRITE_ERRAND_APPLICATION_LEGACY');
      let version = 1;
      if (exists) {
        if (!isRecord(previous) || previous._id !== applicationId || previous.objectId !== command.objectId
          || previous.demandId !== command.objectId || previous.round !== demand.round || previous.roundId !== roundId
          || previous.applicantAccountId !== accountId || previous.status !== 'withdrawn'
          || !positive(previous.version) || previous.version >= Number.MAX_SAFE_INTEGER) throw new Error('REQUEST_WRITE_ERRAND_APPLICATION_EXISTS');
        const priorRevision = typeof previous.activeRevisionId === 'string'
          ? await ports.repairApplications.readRevision(transaction, previous.activeRevisionId) : null;
        if (!matchesRepairApplicationRevision(previous, priorRevision, ports.sha256Utf8Hex)
          || priorRevision.action !== 'withdraw' || priorRevision.revision !== previous.version
          || previous.acceptedDemandRevisionId !== command.objectId) throw new Error('REQUEST_WRITE_ERRAND_APPLICATION_LEGACY');
        version = previous.version + 1;
      }
      const now = ports.nowMilliseconds();
      if (!positive(now)) throw new Error('REQUEST_WRITE_INVALID_CLOCK');
      const revisionId = repairApplicationRevisionId(applicationId, version, ports.sha256Utf8Hex);
      const application = { objectId: command.objectId, demandId: command.objectId, round: demand.round, roundId,
        applicantAccountId: accountId, status: 'active', version, activeRevisionId: revisionId,
        acceptedDemandVersion: command.expectedVersion, acceptedTimeVersion: command.payload.acceptedTimeVersion,
        acceptedDemandRevisionId: command.objectId, acceptedServiceFeeFen: applicationPlan.acceptedServiceFeeFen, rankAt: now, updatedAt: now };
      await ports.repairApplications.createRevision(transaction, revisionId, { _id: revisionId, applicationId,
        revision: version, version: 1, action: exists ? 'reapply' : 'submit', demandRevisionId: command.objectId,
        timeVersion: command.payload.acceptedTimeVersion, priceVersion: command.expectedVersion, createdAt: now, updatedAt: now });
      await ports.createApplicationPrivate(transaction, revisionId, { accountId, applicationId, revisionId,
        explanation: command.payload.explanation ?? null, acceptedServiceFeeFen: applicationPlan.acceptedServiceFeeFen,
        advanceTerms: applicationPlan.advanceTerms, version: 1, createdAt: now, updatedAt: now });
      if (exists) await ports.repairApplications.updateApplication(transaction, applicationId, application);
      else {
        await ports.createApplication(transaction, applicationId, { _id: applicationId, ...application, createdAt: now });
        await ports.appendApplicationId(transaction, demand, applicationId);
      }
      await ports.createIdempotency(transaction, key, { accountId, operation: command.operation, objectId: command.objectId,
        digest, resultId: applicationId, demandVersion: command.expectedVersion, applicationRevisionId: revisionId });
      return { kind: 'application', resultId: applicationId };
    }
    throw new Error('REQUEST_WRITE_INVALID_APPLICATION_KIND');
  }

  if (parsed.kind === 'repair-publication') return persistPublication(transaction, accountId, parsed.kind, parsed.value.command,
    parsed.value.serviceTime.startDateTime, parsed.value.serviceTime.endDateTime, undefined,
    serviceAddress ? { accountId, serviceAddress } : { accountId, detailAddress: parsed.value.privateDetailAddress ?? null },
    digest, ports, parsed.value);
  return persistPublication(transaction, accountId, parsed.kind, parsed.value.command,
    parsed.value.publicProjection.startDateTime, parsed.value.publicProjection.endDateTime, parsed.value.publicProjection.serviceFeeFen,
    { accountId, ...parsed.value.privateProjection }, digest, ports, undefined, parsed.value.publicProjection);
}

async function persistPublication<T>(transaction: T, accountId: string, kind: 'repair-publication' | 'errand-publication', command: { objectId: string; requestId: string; operationKey: string; operation: string }, startText: string, endText: string, fee: number | undefined, privateRecord: object, digest: string, ports: RequestWriteTransactionPorts<T>, repairPlan?: import('../contracts/repair-request-publication').RepairRequestPublicationPlan, errandProjection?: import('../contracts/errand-request-publication').ErrandRequestPublicationPlan['publicProjection']): Promise<RequestWriteProjection> {
  const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, command.objectId]), operation: command.operation,
    operationKey: command.operationKey }, ports.sha256Utf8Hex);
  if (!claim.ok) throw new Error('REQUEST_WRITE_INVALID_IDEMPOTENCY_KEY');
  const key = claim.documentId;
  const start = ports.toEpochMilliseconds(startText);
  const end = ports.toEpochMilliseconds(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start) throw new Error('REQUEST_WRITE_INVALID_TIME');
  const now = ports.nowMilliseconds();
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('REQUEST_WRITE_INVALID_CLOCK');
  let repairPointers: { activeRevisionId: string; currentRoundId: string } | undefined;
  if (kind === 'repair-publication') {
    if (!repairPlan || !ports.repairVersions || !ports.repairApplications) throw new Error('REQUEST_WRITE_REPAIR_VERSION_REQUIRED');
    const facts = verifiedRepairFacts(await ports.repairVersions.resolvePublicationFacts(transaction, accountId, repairPlan), repairPlan.imageAssetIds);
    const activeRevisionId = repairVersionId('revision', command.objectId, 1, ports.sha256Utf8Hex);
    const currentRoundId = repairVersionId('round', command.objectId, 1, ports.sha256Utf8Hex);
    repairPointers = { activeRevisionId, currentRoundId };
    await ports.repairVersions.createRevision(transaction, activeRevisionId, { _id: activeRevisionId, demandId: command.objectId,
      revision: 1, version: 1, timeVersion: 1, priceVersion: 1, title: repairPlan.publicText.title,
      description: repairPlan.publicText.description, communityId: facts.communityId, categoryId: facts.categoryId,
      ...(repairPlan.publicText.landmark === undefined ? {} : { landmark: repairPlan.publicText.landmark }),
      imageIds: [...facts.approvedImageIds], reviewState: facts.reviewState, startAt: start, dueAt: end, createdAt: now, updatedAt: now });
    await ports.repairVersions.createRound(transaction, currentRoundId, { _id: currentRoundId, demandId: command.objectId,
      revisionId: activeRevisionId, roundNo: 1, state: 'open', version: 1, openedAt: now, createdAt: now, updatedAt: now });
    privateRecord = { ...privateRecord, _id: activeRevisionId, revisionId: activeRevisionId, version: 1, createdAt: now, updatedAt: now };
  }
  if (kind === 'errand-publication') {
    if (!ports.repairVersions) throw new Error('REQUEST_WRITE_ERRAND_ROUND_REQUIRED');
    const roundId = errandRoundId(command.objectId, 1, ports.sha256Utf8Hex);
    await ports.repairVersions.createRound(transaction, roundId, { _id: roundId, demandId: command.objectId,
      revisionId: command.objectId, roundNo: 1, state: 'open', version: 1, openedAt: now, createdAt: now, updatedAt: now });
    repairPointers = { activeRevisionId: command.objectId, currentRoundId: roundId };
    if (errandProjection) {
      privateRecord = { ...privateRecord,
        ...(errandProjection.purchaseDescription === undefined ? {} : { purchaseDescription: errandProjection.purchaseDescription }),
        ...(errandProjection.goodsEstimateFen === undefined ? {} : { goodsEstimateFen: errandProjection.goodsEstimateFen }) };
    }
  }
  const { purchaseDescription: _purchaseDescription, goodsEstimateFen: _goodsEstimateFen, ...publicErrand } = errandProjection ?? {};
  const publicDemand: RequestWritePublicDemand = { ...publicErrand, _id: command.objectId, kind: kind === 'repair-publication' ? 'repair' : 'errand',
    status: 'open', round: 1, version: 1, timeVersion: 1, serviceStartsAtEpochMs: start,
    serviceExpiresAtEpochMs: end, ownerAccountId: accountId, applicationIds: [],
    ...(fee === undefined ? {} : { serviceFeeFen: fee }), ...repairPointers,
    ...(kind === 'repair-publication' ? { repairApplicationKeyVersion: 1 as const } : { errandApplicationKeyVersion: 1 as const }) };
  await ports.createPublicDemand(transaction, publicDemand);
  await ports.createDemandPrivate(transaction, repairPointers?.activeRevisionId ?? command.objectId, privateRecord);
  await ports.createIdempotency(transaction, key, { accountId, operation: command.operation, objectId: command.objectId,
    digest, resultId: command.objectId, createdAtMs: now });
  return { kind: 'publication', resultId: command.objectId };
}

function matchesLegacyExplanation(parsed: NewWorkRequestCommand, digest: unknown, sha: IdempotencySha256Utf8Hex) {
  if (parsed.kind !== 'application' || parsed.value.kind !== 'repair' || parsed.value.legacyExplanation === undefined) return false;
  const normalized = normalizeCommand(parsed);
  const payload = { ...normalized.payload, explanation: parsed.value.legacyExplanation };
  return digest === sha(stableJson({ ...normalized, payload }));
}

function normalizeCommand(parsed: NewWorkRequestCommand) {
  const command = parsed.value.command;
  return { operation: command.operation, objectId: command.objectId, expectedVersion: command.expectedVersion, payload: command.payload };
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
