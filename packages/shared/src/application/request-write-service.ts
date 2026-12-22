import type { NewWorkRequestCommand } from './run-new-qualified-request-command';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';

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
  readonly ownerAccountId: string;
  readonly applicationIds: readonly string[];
}

export type RequestWriteProjection = { readonly kind: 'publication' | 'application'; readonly resultId: string };

export interface RequestWriteTransactionPorts<T> {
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
): Promise<RequestWriteProjection> {
  const envelope = parsed.value.command;
  const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, envelope.objectId]), operation: envelope.operation,
    operationKey: envelope.operationKey }, ports.sha256Utf8Hex);
  if (!claim.ok) throw new Error('REQUEST_WRITE_INVALID_IDEMPOTENCY_KEY');
  const key = claim.documentId;
  const digest = ports.sha256Utf8Hex(stableJson(normalizeCommand(parsed)));
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('REQUEST_WRITE_INVALID_DIGEST');
  const prior = await ports.readIdempotency(transaction, key);
  if (prior !== null) {
    if (!isRecord(prior) || prior.accountId !== accountId || prior.operation !== envelope.operation
      || prior.objectId !== envelope.objectId || prior.digest !== digest || typeof prior.resultId !== 'string') {
      throw new Error('REQUEST_WRITE_IDEMPOTENCY_CONFLICT');
    }
    return { kind: envelope.operation.endsWith('.apply') ? 'application' : 'publication', resultId: prior.resultId };
  }
  if (parsed.kind === 'application') {
    const applicationPlan = parsed.value;
    const command = applicationPlan.command;
    const applicationId = key;
    const demand = await ports.readDemand(transaction, command.objectId);
    const now = ports.nowEpochMilliseconds();
    if (!isRecord(demand) || demand._id !== command.objectId || demand.status !== 'open'
      || demand.version !== command.expectedVersion || demand.kind !== applicationPlan.kind || demand.ownerAccountId === accountId
      || !positive(demand.round) || !positive(demand.timeVersion) || !positive(demand.serviceStartsAtEpochMs)
      || !positive(demand.serviceExpiresAtEpochMs) || demand.serviceStartsAtEpochMs <= now || demand.serviceExpiresAtEpochMs <= now
      || command.payload.acceptedTimeVersion !== demand.timeVersion) throw new Error('REQUEST_WRITE_DEMAND_STALE');
    if (applicationPlan.kind === 'errand' && applicationPlan.acceptedServiceFeeFen !== demand.serviceFeeFen) throw new Error('REQUEST_WRITE_TERMS_MISMATCH');
    const application = { _id: applicationId, objectId: command.objectId, demandId: command.objectId, round: demand.round,
      applicantAccountId: accountId, status: 'active', acceptedDemandVersion: command.expectedVersion,
      acceptedTimeVersion: command.payload.acceptedTimeVersion,
      ...(applicationPlan.kind === 'errand' ? { acceptedServiceFeeFen: applicationPlan.acceptedServiceFeeFen } : {}) };
    const privateRecord = applicationPlan.kind === 'repair'
      ? { explanation: command.payload.explanation ?? null, estimatedServiceFeeFen: applicationPlan.estimatedServiceFeeFen ?? null }
      : { explanation: command.payload.explanation ?? null, acceptedServiceFeeFen: applicationPlan.acceptedServiceFeeFen,
        advanceTerms: applicationPlan.advanceTerms };
    await ports.createApplication(transaction, applicationId, application);
    await ports.createApplicationPrivate(transaction, applicationId, { accountId, ...privateRecord });
    await ports.appendApplicationId(transaction, demand, applicationId);
    await ports.createIdempotency(transaction, key, { accountId, operation: command.operation, objectId: command.objectId, digest,
      resultId: applicationId, demandVersion: command.expectedVersion });
    return { kind: 'application', resultId: applicationId };
  }

  if (parsed.kind === 'repair-publication') return persistPublication(transaction, accountId, parsed.kind, parsed.value.command,
    parsed.value.serviceTime.startDateTime, parsed.value.serviceTime.endDateTime, undefined,
    { accountId, detailAddress: parsed.value.privateDetailAddress ?? null, imageAssetIds: parsed.value.imageAssetIds }, digest, ports);
  return persistPublication(transaction, accountId, parsed.kind, parsed.value.command,
    parsed.value.publicProjection.startDateTime, parsed.value.publicProjection.endDateTime, parsed.value.publicProjection.serviceFeeFen,
    { accountId, ...parsed.value.privateProjection }, digest, ports);
}

async function persistPublication<T>(transaction: T, accountId: string, kind: 'repair-publication' | 'errand-publication', command: { objectId: string; requestId: string; operationKey: string; operation: string }, startText: string, endText: string, fee: number | undefined, privateRecord: object, digest: string, ports: RequestWriteTransactionPorts<T>): Promise<RequestWriteProjection> {
  const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, command.objectId]), operation: command.operation,
    operationKey: command.operationKey }, ports.sha256Utf8Hex);
  if (!claim.ok) throw new Error('REQUEST_WRITE_INVALID_IDEMPOTENCY_KEY');
  const key = claim.documentId;
  const start = ports.toEpochMilliseconds(startText);
  const end = ports.toEpochMilliseconds(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start) throw new Error('REQUEST_WRITE_INVALID_TIME');
  const now = ports.nowMilliseconds();
  if (!Number.isSafeInteger(now) || now <= 0) throw new Error('REQUEST_WRITE_INVALID_CLOCK');
  const publicDemand: RequestWritePublicDemand = { _id: command.objectId, kind: kind === 'repair-publication' ? 'repair' : 'errand',
    status: 'open', round: 1, version: 1, timeVersion: 1, serviceStartsAtEpochMs: start,
    serviceExpiresAtEpochMs: end, ownerAccountId: accountId, applicationIds: [],
    ...(fee === undefined ? {} : { serviceFeeFen: fee }) };
  await ports.createPublicDemand(transaction, publicDemand);
  await ports.createDemandPrivate(transaction, command.objectId, privateRecord);
  await ports.createIdempotency(transaction, key, { accountId, operation: command.operation, objectId: command.objectId,
    digest, resultId: command.objectId, createdAtMs: now });
  return { kind: 'publication', resultId: command.objectId };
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
