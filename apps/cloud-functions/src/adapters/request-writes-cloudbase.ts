import type { RequestWritePublicDemand, RequestWriteTransactionPorts } from '../../../../packages/shared/src/application/request-write-service';
import { createCloudBasePrivateAddressBookTransactionRunner, type CloudBaseF09Transaction, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';
import { readCloudBaseTransactionDocument, type CloudBaseTransactionDocumentPort } from './private-address-book-cloudbase-transaction-document-reader';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { createLocalRequestWriteEntrypoint } from '../entrypoints/request-writes-local';
import { persistNewRequestCommand } from '../../../../packages/shared/src/application/request-write-service';
import type { RunNewQualifiedRequestCommandPorts } from '../../../../packages/shared/src/application/run-new-qualified-request-command';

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
) {
  const storage = createCloudBaseRequestWritePorts(database, collections, time, sha256Utf8Hex);
  const { expectedEnvironmentId, readVerifiedInvocation, ...authorization } = host;
  return createLocalRequestWriteEntrypoint({ ...authorization, expectedEnvironmentId, readVerifiedInvocation,
    runAtomic: storage.runAtomic,
    persist: (transaction, accountId, parsed) => persistNewRequestCommand(transaction, accountId, parsed, storage),
  });
}

/** Candidate-only storage adapter. Collection mapping/permissions require independent deployment evidence. */
export function createCloudBaseRequestWritePorts<T extends CloudBaseF09Transaction & CloudBaseTransactionDocumentPort>(
  database: CloudBaseF09TransactionDatabase<T>,
  collections: RequestWriteCandidateCollections,
  time: { readonly nowMilliseconds: () => number; readonly nowEpochMilliseconds: () => number; readonly toEpochMilliseconds: (input: string) => number },
  sha256Utf8Hex: (input: string) => string,
): RequestWriteTransactionPorts<T> & { readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R> } {
  const names = Object.values(collections);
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
    readDemand: (tx, id) => read(tx, collections.demands, id),
    createPublicDemand: (tx, row: RequestWritePublicDemand) => create(tx, collections.demands, row._id, {
      kind: row.kind, status: row.status, round: row.round, version: row.version, timeVersion: row.timeVersion,
      serviceStartsAtEpochMs: row.serviceStartsAtEpochMs, serviceExpiresAtEpochMs: row.serviceExpiresAtEpochMs,
      ...(row.serviceFeeFen === undefined ? {} : { serviceFeeFen: row.serviceFeeFen }), ownerAccountId: row.ownerAccountId,
      applicationIds: [...row.applicationIds],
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
