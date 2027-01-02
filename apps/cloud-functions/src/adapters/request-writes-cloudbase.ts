import type { RequestWritePublicDemand, RequestWriteTransactionPorts } from '../../../../packages/shared/src/application/request-write-service';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN, createCloudBasePrivateAddressBookTransactionRunner, type CloudBaseF09Transaction, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';
import { readCloudBaseTransactionDocument, type CloudBaseTransactionDocumentPort, type CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { createLocalRequestWriteEntrypoint } from '../entrypoints/request-writes-local';
import { persistNewRequestCommand, queryNewRequestCommand } from '../../../../packages/shared/src/application/request-write-service';
import type { RunNewQualifiedRequestCommandPorts } from '../../../../packages/shared/src/application/run-new-qualified-request-command';
import { createCloudBaseRepairVersionPorts, createCloudBaseRepairApplicationVersionPorts, type RepairVersionCollections } from './repair-version-cloudbase';
import type { RepairVersionPorts } from '../../../../packages/shared/src/application/repair-request-version';
import { readVerifiedInvocationIdentity } from '../entrypoints/verified-invocation-identity';
import { queryRepairApplicationWithdrawal, queryRepairWithdrawalResult, withdrawRepairApplication } from '../../../../packages/shared/src/application/repair-application-withdrawal';

export function createCloudBaseRepairWithdrawalResultQuery<T extends CloudBaseDocumentReadPort>(options: {
  readonly expectedWechatAppId: string; readonly expectedEnvironmentId: string;
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly runReadOnly: <R>(work: (view: T) => Promise<R>) => Promise<R>;
  readonly findBindingsForRead: (view: T, identity: { appId: string; openId: string }) => Promise<unknown>;
  readonly collections: { readonly idempotency: string; readonly applications: string; readonly applicationRevisions: string };
  readonly sha256Utf8Hex: (input: string) => string;
}) {
  const names = Object.values(options.collections);
  if (!/^wx[0-9a-f]{16}$/.test(options.expectedWechatAppId) || !options.expectedEnvironmentId?.trim()
    || names.some(name => typeof name !== 'string' || !name || name.trim() !== name) || new Set(names).size !== 3) {
    throw new Error('WITHDRAW_INVALID_QUERY_CONFIGURATION');
  }
  return async (input: unknown, context: unknown) => {
    let identity;
    try { identity = readVerifiedInvocationIdentity(options.readVerifiedInvocation(context), options.expectedWechatAppId, options.expectedEnvironmentId); }
    catch { return { kind: 'forbidden' } as const; }
    if (!identity) return { kind: 'forbidden' } as const;
    const verified = identity;
    return queryRepairWithdrawalResult(input, { expectedWechatAppId: options.expectedWechatAppId,
      readVerifiedWechatIdentity: async () => verified, runReadOnly: options.runReadOnly,
      findBindings: options.findBindingsForRead, sha256Utf8Hex: options.sha256Utf8Hex,
      readReceipt: (tx, id) => readCloudBaseTransactionDocument(tx, options.collections.idempotency, id),
      readApplication: (tx, id) => readCloudBaseTransactionDocument(tx, options.collections.applications, id),
      readRevision: (tx, id) => readCloudBaseTransactionDocument(tx, options.collections.applicationRevisions, id) });
  };
}

/** Read-only original-key recovery. No write runner or implicit replay is used. */
export function createCloudBaseLocalRequestWriteQuery<T extends CloudBaseDocumentReadPort>(options: {
  readonly expectedWechatAppId: string; readonly expectedEnvironmentId: string;
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly runReadOnly: <R>(work: (view: T) => Promise<R>) => Promise<R>;
  readonly findBindingsForRead: (view: T, identity: { appId: string; openId: string }) => Promise<unknown>;
  readonly idempotencyCollection: string; readonly sha256Utf8Hex: (input: string) => string;
}) {
  if (!/^wx[0-9a-f]{16}$/.test(options.expectedWechatAppId) || !options.expectedEnvironmentId?.trim()
    || !options.idempotencyCollection?.trim()) throw new Error('REQUEST_WRITE_INVALID_QUERY_CONFIGURATION');
  return async (input: unknown, context: unknown) => {
    let identity;
    try { identity = readVerifiedInvocationIdentity(options.readVerifiedInvocation(context), options.expectedWechatAppId, options.expectedEnvironmentId); }
    catch { return { kind: 'forbidden' } as const; }
    if (!identity) return { kind: 'forbidden' } as const;
    const verified = identity;
    if (isWithdrawalCommand(input)) {
      return queryRepairApplicationWithdrawal(input, { expectedWechatAppId: options.expectedWechatAppId,
        readVerifiedWechatIdentity: async () => verified, runReadOnly: options.runReadOnly,
        findBindings: options.findBindingsForRead, sha256Utf8Hex: options.sha256Utf8Hex,
        readReceipt: (view, id) => readCloudBaseTransactionDocument(view, options.idempotencyCollection, id) });
    }
    return queryNewRequestCommand(input, { expectedWechatAppId: options.expectedWechatAppId,
      readVerifiedWechatIdentity: async () => verified, runReadOnly: options.runReadOnly, findBindingsForRead: options.findBindingsForRead,
      readIdempotency: (view, id) => readCloudBaseTransactionDocument(view, options.idempotencyCollection, id), sha256Utf8Hex: options.sha256Utf8Hex });
  };
}

export interface RequestWriteCandidateCollections {
  readonly demands: string;
  readonly demandPrivate: string;
  readonly applications: string;
  readonly applicationPrivate: string;
  readonly idempotency: string;
}

export type LocalRequestWriteHostPorts<T> = Omit<RunNewQualifiedRequestCommandPorts<T>, 'runAtomic' | 'readVerifiedWechatIdentity'> & {
  readonly expectedEnvironmentId: string;
  readonly readVerifiedInvocation: (runtimeContext: unknown) => unknown;
  readonly readVerifiedWechatIdentity: () => Promise<unknown>;
};

/** Explicit local composition for SDK stubs and isolated candidate validation. */
export function createCloudBaseLocalRequestWriteEntrypoint<T extends CloudBaseF09Transaction & CloudBaseTransactionDocumentPort>(
  database: CloudBaseF09TransactionDatabase<T>,
  collections: RequestWriteCandidateCollections,
  time: { readonly nowMilliseconds: () => number; readonly nowEpochMilliseconds: () => number; readonly toEpochMilliseconds: (input: string) => number },
  sha256Utf8Hex: (input: string) => string,
  host: LocalRequestWriteHostPorts<T>,
  repair?: { readonly collections: RepairVersionCollections; readonly resolvePublicationFacts: RepairVersionPorts<T>['resolvePublicationFacts']; readonly withdrawalOutbox?: string },
) {
  if (repair?.withdrawalOutbox && [...Object.values(collections), ...Object.values(repair.collections)].includes(repair.withdrawalOutbox)) {
    throw new Error('WITHDRAW_INVALID_OUTBOX');
  }
  const storage = createCloudBaseRequestWritePorts(database, collections, time, sha256Utf8Hex, repair);
  const { expectedEnvironmentId, readVerifiedInvocation, ...authorization } = host;
  const write = createLocalRequestWriteEntrypoint({ ...authorization, expectedEnvironmentId, readVerifiedInvocation,
    runAtomic: storage.runAtomic,
    persist: (transaction, accountId, parsed) => persistNewRequestCommand(transaction, accountId, parsed, storage),
  });
  const notify = repair?.withdrawalOutbox ? createWithdrawalNotifier<T>(repair.withdrawalOutbox, sha256Utf8Hex) : null;
  return async (input: unknown, context: unknown) => {
    if (!isWithdrawalCommand(input)) return write(input, context);
    let identity;
    try { identity = readVerifiedInvocationIdentity(readVerifiedInvocation(context), host.expectedWechatAppId, expectedEnvironmentId); }
    catch { return { status: 'rejected', code: 'unverified-invocation' } as const; }
    if (!identity) return { status: 'rejected', code: 'unverified-invocation' } as const;
    if (!storage.repairApplications || !storage.repairVersions || !notify) return { status: 'rejected', code: 'withdrawal-unavailable' } as const;
    const verified = identity;
    try {
      const result = await withdrawRepairApplication(input, { ...authorization,
        readVerifiedWechatIdentity: async () => verified, runAtomic: storage.runAtomic, sha256Utf8Hex,
        nowMilliseconds: time.nowMilliseconds, findBindings: host.findWechatAccountBindingsForWrite,
        readReceipt: storage.readIdempotency, createReceipt: storage.createIdempotency,
        readDemand: storage.readDemand, versions: storage.repairVersions, applications: storage.repairApplications,
        notifyPublisher: notify });
      if (result.kind === 'unknown') return { status: 'unknown' } as const;
      return result.kind === 'withdrawn' ? { status: 'succeeded', result } as const : { status: 'rejected', code: result.kind } as const;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) return { status: 'unknown' } as const;
      return { status: 'rejected', code: 'write-failed' } as const;
    }
  };
}

function isWithdrawalCommand(input: unknown): boolean {
  try { return typeof input === 'object' && input !== null && Object.hasOwn(input, 'operation')
    && 'operation' in input && input.operation === 'application.withdraw'; }
  catch { return false; }
}

function createWithdrawalNotifier<T extends CloudBaseTransactionDocumentPort>(collection: string, sha256: (value: string) => string) {
  if (!collection || collection.trim() !== collection) throw new Error('WITHDRAW_INVALID_OUTBOX');
  return async (tx: T, row: { applicationId: string; applicationRevisionId: string; roundId: string; objectId: string; recipientId: string; createdAtMs: number; sourceVersion: number; requestId: string }) => {
    const hash = sha256(JSON.stringify(['o2o.application.withdrawn.notice', 1, row.applicationRevisionId, row.recipientId]));
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('WITHDRAW_INVALID_OUTBOX_KEY');
    const id = 'application_withdraw_notice_v1_' + hash;
    const receipt = requireSingleDocumentAddReceipt(await tx.collection(collection).add({ _id: id, eventKey: id, ...row,
      eventType: 'application-withdrawn', channel: 'in-app', state: 'pending' }), 'transaction');
    if (receipt.documentId !== id) throw new Error('WITHDRAW_UNCONFIRMED_OUTBOX');
  };
}

/** Candidate-only storage adapter. Collection mapping/permissions require independent deployment evidence. */
export function createCloudBaseRequestWritePorts<T extends CloudBaseF09Transaction & CloudBaseTransactionDocumentPort>(
  database: CloudBaseF09TransactionDatabase<T>,
  collections: RequestWriteCandidateCollections,
  time: { readonly nowMilliseconds: () => number; readonly nowEpochMilliseconds: () => number; readonly toEpochMilliseconds: (input: string) => number },
  sha256Utf8Hex: (input: string) => string,
  repair?: { readonly collections: RepairVersionCollections; readonly resolvePublicationFacts: RepairVersionPorts<T>['resolvePublicationFacts'] },
): RequestWriteTransactionPorts<T> & { readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R> } {
  const names = [...Object.values(collections), ...(repair ? Object.values(repair.collections) : [])];
  if (names.some((name) => !name || name.trim() !== name) || new Set(names).size !== names.length) throw new Error('REQUEST_WRITE_INVALID_COLLECTIONS');
  async function read(tx: T, collection: string, id: string) {
    return readCloudBaseTransactionDocument(tx, collection, id);
  }
  async function create(tx: T, collection: string, id: string, data: object) {
    const receipt = requireSingleDocumentAddReceipt(await tx.collection(collection).add({ ...data, _id: id }), 'transaction');
    if (receipt.documentId !== id) throw new Error('REQUEST_WRITE_UNCONFIRMED_ADD');
  }
  return {
    ...time, sha256Utf8Hex, runAtomic: createCloudBasePrivateAddressBookTransactionRunner(database),
    ...(repair ? { repairVersions: createCloudBaseRepairVersionPorts<T>(repair.collections, repair.resolvePublicationFacts) } : {}),
    ...(repair?.collections.applicationRevisions ? { repairApplications: createCloudBaseRepairApplicationVersionPorts<T>(
      collections.applications, repair.collections.applicationRevisions) } : {}),
    readDemand: (tx, id) => read(tx, collections.demands, id),
    createPublicDemand: (tx, row: RequestWritePublicDemand) => create(tx, collections.demands, row._id, {
      kind: row.kind, status: row.status, round: row.round, version: row.version, timeVersion: row.timeVersion,
      serviceStartsAtEpochMs: row.serviceStartsAtEpochMs, serviceExpiresAtEpochMs: row.serviceExpiresAtEpochMs,
      ...(row.serviceFeeFen === undefined ? {} : { serviceFeeFen: row.serviceFeeFen }), ownerAccountId: row.ownerAccountId,
      ...(row.title === undefined ? {} : { title: row.title }), ...(row.description === undefined ? {} : { description: row.description }),
      ...(row.taskType === undefined ? {} : { taskType: row.taskType }), ...(row.community === undefined ? {} : { community: row.community }),
      ...(row.landmark === undefined ? {} : { landmark: row.landmark }),
      ...(row.communityId === undefined ? {} : { communityId: row.communityId }), ...(row.categoryId === undefined ? {} : { categoryId: row.categoryId }),
      applicationIds: [...row.applicationIds],
      ...(row.repairApplicationKeyVersion === undefined ? {} : { repairApplicationKeyVersion: row.repairApplicationKeyVersion }),
      ...(row.errandApplicationKeyVersion === undefined ? {} : { errandApplicationKeyVersion: row.errandApplicationKeyVersion }),
      ...(row.activeRevisionId === undefined ? {} : { activeRevisionId: row.activeRevisionId, currentRoundId: row.currentRoundId }),
    }),
    appendApplicationId: async (tx, demand, applicationId) => {
      if (!demand || typeof demand !== 'object' || !('_id' in demand) || typeof demand._id !== 'string'
        || !('applicationIds' in demand) || !Array.isArray(demand.applicationIds)
        || demand.applicationIds.some((id) => typeof id !== 'string' || !id.trim())
        || new Set(demand.applicationIds).size !== demand.applicationIds.length || demand.applicationIds.includes(applicationId)) {
        throw new Error('REQUEST_WRITE_INVALID_APPLICATION_ROSTER');
      }
      const result: unknown = await tx.collection(collections.demands).doc(demand._id).update({
        applicationIds: [...demand.applicationIds, applicationId],
      });
      if (!result || typeof result !== 'object' || !('updated' in result) || result.updated !== 1
        || ('code' in result && result.code)) {
        throw new Error('REQUEST_WRITE_UNCONFIRMED_ROSTER_UPDATE');
      }
    },
    createDemandPrivate: (tx, id, row) => create(tx, collections.demandPrivate, id, row),
    createApplication: (tx, id, row) => create(tx, collections.applications, id, row),
    createApplicationPrivate: (tx, id, row) => create(tx, collections.applicationPrivate, id, row),
    readIdempotency: (tx, id) => read(tx, collections.idempotency, id),
    createIdempotency: (tx, id, row) => create(tx, collections.idempotency, id, row),
  };
}
