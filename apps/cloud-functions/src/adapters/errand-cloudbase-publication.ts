import {
  publishErrandRequest,
  queryErrandPublication,
  type ErrandPublicationQueryPorts,
  type ErrandPublicationWritePorts,
} from '../../../../packages/shared/src/application/errand-publication-service';
import { CloudBaseAddUnconfirmedError, requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import {
  createCloudBasePrivateAddressBookTransactionRunner,
  type CloudBaseF09Transaction,
  type CloudBaseF09TransactionDatabase,
} from './private-address-book-cloudbase-transaction-runner';
import { sha256Utf8Hex } from './sha256-utf8';

export interface ErrandPublicationCollections {
  readonly publicRequests: string;
  readonly privateRequests: string;
  readonly originalResults: string;
  readonly audit: string;
}

interface CloudBaseDocumentRead {
  collection(name: string): { doc(id: string): { get(): Promise<unknown> } };
}

export interface CloudBasePublicationTransaction extends CloudBaseF09Transaction {
  collection(name: string): {
    doc(id: string): { get(): Promise<unknown> };
    add(data: object): Promise<unknown>;
  };
}

export type PublicationAuthorization<T> = Omit<ErrandPublicationWritePorts<T>,
  'sha256Utf8Hex' | 'runAtomic' | 'readOriginal' | 'insertOriginal' | 'insertPublic' | 'insertPrivate' | 'insertAudit'>;

export function createCloudBaseErrandPublication<T extends CloudBasePublicationTransaction>(
  database: CloudBaseF09TransactionDatabase<T> & CloudBaseDocumentRead,
  collections: ErrandPublicationCollections,
) {
  const { publicRequests, privateRequests, originalResults, audit } = collections;
  const names = [publicRequests, privateRequests, originalResults, audit];
  if (names.some((name) => typeof name !== 'string' || name.length === 0 || name.trim() !== name)
    || new Set(names).size !== names.length) {
    throw new Error('ERRAND_PUBLICATION_INVALID_COLLECTIONS');
  }
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);

  return {
    publish(input: unknown, authorization: PublicationAuthorization<T>) {
      return publishErrandRequest(input, {
        ...authorization,
        sha256Utf8Hex,
        runAtomic,
        readOriginal: (transaction, id) => readDocument(transaction.collection(originalResults).doc(id), id, 'transaction'),
        insertOriginal: (transaction, id, record) => insert(transaction, originalResults, id, record),
        insertPublic: (transaction, id, record) => insert(transaction, publicRequests, id, record),
        insertPrivate: (transaction, id, record) => insert(transaction, privateRequests, id, record),
        insertAudit: (transaction, id, record) => insert(transaction, audit, id, record),
      });
    },
    query(input: unknown, identity: Omit<ErrandPublicationQueryPorts, 'sha256Utf8Hex' | 'readOriginal'>) {
      return queryErrandPublication(input, {
        ...identity,
        sha256Utf8Hex,
        readOriginal: (id) => readDocument(database.collection(originalResults).doc(id), id, 'single'),
      });
    },
  };
}

async function insert(transaction: CloudBasePublicationTransaction, collection: string, id: string, record: object) {
  const result = await transaction.collection(collection).add({ ...record, _id: id });
  const receipt = requireSingleDocumentAddReceipt(result, 'transaction');
  if (receipt.documentId !== id) throw new CloudBaseAddUnconfirmedError();
}

async function readDocument(document: { get(): Promise<unknown> }, id: string, mode: 'transaction' | 'single') {
  let result: unknown;
  try {
    result = await document.get();
  } catch (error) {
    if (isMissingDocument(error)) return null;
    throw error;
  }
  if (isMissingDocument(result)) return null;
  if (!isRecord(result) || result.code || !Object.hasOwn(result, 'data')) {
    throw new Error('ERRAND_PUBLICATION_UNCONFIRMED_READ');
  }
  let record: unknown = result.data;
  // The SDK can return an array for a transactional document read in gateway mode.
  if (mode === 'single' || Array.isArray(record)) {
    if (!Array.isArray(record) || record.length > 1) throw new Error('ERRAND_PUBLICATION_UNCONFIRMED_READ');
    if (record.length === 0) return null;
    record = record[0];
  } else if (record === null) {
    return null;
  }
  if (!isRecord(record) || record._id !== id) throw new Error('ERRAND_PUBLICATION_UNCONFIRMED_READ');
  return record;
}

function isMissingDocument(value: unknown) {
  return isRecord(value) && value.code === 'DOCUMENT_NOT_FOUND';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
