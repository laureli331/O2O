import { parseErrandRequestPublicationCommand, type ErrandRequestPublicationPlan } from '../contracts/errand-request-publication';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts } from './resolve-account-identity';
import { runNewQualifiedRequestCommand, type RunNewQualifiedRequestCommandPorts } from './run-new-qualified-request-command';

type StoredPublication = {
  readonly accountId: string;
  readonly objectId: string;
  readonly requestId: string;
  readonly digest: string;
};

export interface ErrandPublicationWritePorts<T> extends RunNewQualifiedRequestCommandPorts<T> {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  readonly nowMilliseconds: () => number;
  /** Check current publication restrictions and the configured community and task type in the transaction. */
  readonly canPublish: (transaction: T, accountId: string, selection: Pick<ErrandRequestPublicationPlan['publicProjection'], 'community' | 'taskType'>) => Promise<boolean>;
  readonly readOriginal: (transaction: T, claimId: string) => Promise<unknown>;
  /** All inserts are create-only and must throw on conflict or an unconfirmed write receipt. */
  readonly insertOriginal: (transaction: T, claimId: string, record: StoredPublication) => Promise<void>;
  readonly insertPublic: (transaction: T, objectId: string, record: ErrandRequestPublicationPlan['publicProjection'] & { readonly status: 'open'; readonly version: 1 }) => Promise<void>;
  readonly insertPrivate: (transaction: T, objectId: string, record: ErrandRequestPublicationPlan['privateProjection'] & { readonly accountId: string }) => Promise<void>;
  readonly insertAudit: (transaction: T, claimId: string, record: Omit<StoredPublication, 'digest'> & { readonly operation: 'errand.publish'; readonly occurredAtMs: number }) => Promise<void>;
}

export interface ErrandPublicationQueryPorts extends ResolveAccountIdentityPorts {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  readonly readOriginal: (claimId: string) => Promise<unknown>;
}

type PublicationOutcome =
  | { readonly kind: 'published' | 'replayed'; readonly objectId: string; readonly requestId: string }
  | { readonly kind: 'publication-denied' | 'payload-mismatch' }
  | { readonly kind: 'unknown'; readonly requestId: string };

export async function publishErrandRequest<T>(input: unknown, ports: ErrandPublicationWritePorts<T>) {
  if (typeof input !== 'object' || input === null || !('operation' in input) || input.operation !== 'errand.publish') {
    return { kind: 'invalid-command', reason: 'invalid-operation' } as const;
  }
  return runNewQualifiedRequestCommand(input, ports, async (transaction, accountId, parsed): Promise<PublicationOutcome> => {
    if (parsed.kind !== 'errand-publication') throw new Error('ERRAND_PUBLICATION_OPERATION_MISMATCH');
    const plan = parsed.value;
    const { objectId, requestId, operation } = plan.command;
    const { claimId, digest } = publicationIdentity(accountId, plan, ports.sha256Utf8Hex);
    const original = await ports.readOriginal(transaction, claimId);
    if (original !== null) return readOutcome(original, accountId, objectId, digest);

    const { community, taskType } = plan.publicProjection;
    if (await ports.canPublish(transaction, accountId, { community, taskType }) !== true) {
      return { kind: 'publication-denied' };
    }
    const occurredAtMs = ports.nowMilliseconds();
    if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs < 0) throw new Error('ERRAND_PUBLICATION_INVALID_SERVER_TIME');

    const identity = { accountId, objectId, requestId };
    await ports.insertOriginal(transaction, claimId, { ...identity, digest });
    await ports.insertPublic(transaction, objectId, { ...plan.publicProjection, status: plan.initialStatus, version: plan.initialVersion });
    await ports.insertPrivate(transaction, objectId, { ...plan.privateProjection, accountId });
    await ports.insertAudit(transaction, claimId, { ...identity, operation, occurredAtMs });
    return { kind: 'published', objectId, requestId };
  });
}

/** A missing original stays unknown. This entry point performs no mutation. */
export async function queryErrandPublication(input: unknown, ports: ErrandPublicationQueryPorts) {
  const parsed = parseErrandRequestPublicationCommand(input);
  if (!parsed.ok) return { kind: 'invalid-command', reason: parsed.reason } as const;
  const identity = await resolveAccountIdentity(ports);
  if (identity.kind !== 'resolved') return identity;
  const { objectId, requestId } = parsed.value.command;
  const { claimId, digest } = publicationIdentity(identity.accountId, parsed.value, ports.sha256Utf8Hex);
  const original = await ports.readOriginal(claimId);
  return original === null
    ? { kind: 'unknown', requestId } as const
    : readOutcome(original, identity.accountId, objectId, digest);
}

function publicationIdentity(accountId: string, plan: ErrandRequestPublicationPlan, sha256: IdempotencySha256Utf8Hex) {
  const { operation, operationKey, objectId } = plan.command;
  const key = createIdempotencyDocumentId({ trustedScope: accountId, operation, operationKey }, sha256);
  const digest = sha256(JSON.stringify(['o2o.errand.publish', 1, objectId, plan.publicProjection, plan.privateProjection]));
  if (!key.ok || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('ERRAND_PUBLICATION_INVALID_IDEMPOTENCY');
  return { claimId: key.documentId, digest };
}

function readOutcome(original: unknown, accountId: string, objectId: string, digest: string): PublicationOutcome {
  if (typeof original !== 'object' || original === null || Array.isArray(original)
    || !('accountId' in original) || original.accountId !== accountId
    || !('objectId' in original) || typeof original.objectId !== 'string' || original.objectId.trim().length === 0
    || !('requestId' in original) || typeof original.requestId !== 'string' || original.requestId.trim().length === 0
    || !('digest' in original) || typeof original.digest !== 'string' || !/^[a-f0-9]{64}$/.test(original.digest)) {
    throw new Error('ERRAND_PUBLICATION_INVALID_ORIGINAL');
  }
  if (original.digest !== digest) return { kind: 'payload-mismatch' };
  if (original.objectId !== objectId) throw new Error('ERRAND_PUBLICATION_INVALID_ORIGINAL');
  return { kind: 'replayed', objectId, requestId: original.requestId };
}
