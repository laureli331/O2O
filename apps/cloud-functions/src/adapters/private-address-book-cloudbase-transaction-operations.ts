import type { PrivateAddressBookPhysicalDocumentStore } from '../../../../packages/shared/src/contracts/private-address-book-record-store';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import {
  readPrivateAddressBookDocumentInCloudBaseTransaction,
  type CloudBaseTransactionDocumentPort,
} from './private-address-book-cloudbase-transaction-document-reader';

type TransactionDocumentOperations = Omit<
  PrivateAddressBookPhysicalDocumentStore<CloudBaseTransactionDocumentPort>,
  'runAtomic'
>;

class CloudBaseF09WriteUnconfirmedError extends Error {
  readonly code = 'CLOUDBASE_F09_WRITE_UNCONFIRMED';

  constructor() {
    super('CloudBase did not confirm the requested F09 document write');
    this.name = 'CloudBaseF09WriteUnconfirmedError';
  }
}

/** Binds single-document transaction operations; transaction lifecycle stays injected. */
export function createCloudBasePrivateAddressBookTransactionOperations(): TransactionDocumentOperations {
  return {
    getDocument: readPrivateAddressBookDocumentInCloudBaseTransaction,
    addDocument: async (transaction, collection, record) => {
      const recordId = readRecordId(record);
      const result: unknown = await transaction.collection(collection).add(record);
      const receipt = requireSingleDocumentAddReceipt(result, 'transaction');
      if (receipt.documentId !== recordId) throw new CloudBaseF09WriteUnconfirmedError();
    },
    setDocument: async (transaction, collection, documentId, record) => {
      const data = withoutRecordId(documentId, record);
      const result: unknown = await transaction.collection(collection).doc(documentId).set(data);
      assertConfirmedSdkResult(result);
      if (!isConfirmedSet(result, documentId)) throw new CloudBaseF09WriteUnconfirmedError();
    },
    updateDocument: async (transaction, collection, documentId, patch) => {
      const data = readPatch(patch);
      const result: unknown = await transaction.collection(collection).doc(documentId).update(data);
      assertConfirmedSdkResult(result);
      if (!isRecord(result) || result.updated !== 1) throw new CloudBaseF09WriteUnconfirmedError();
    },
    deleteDocument: async (transaction, collection, documentId) => {
      const result: unknown = await transaction.collection(collection).doc(documentId).remove();
      assertConfirmedSdkResult(result);
      if (!isRecord(result) || (result.deleted !== 1 && result.deleted !== '1')) {
        throw new CloudBaseF09WriteUnconfirmedError();
      }
    },
  };
}

function readRecordId(record: object): string {
  if (!isRecord(record) || !isNonblankString(record._id)) throw new CloudBaseF09WriteUnconfirmedError();
  return record._id;
}

function withoutRecordId(documentId: string, record: object): Record<string, unknown> {
  if (!isNonblankString(documentId) || !isRecord(record) || record._id !== documentId) {
    throw new CloudBaseF09WriteUnconfirmedError();
  }
  const data: Record<string, unknown> = { ...record };
  delete data._id;
  return data;
}

function readPatch(patch: object): Record<string, unknown> {
  if (!isRecord(patch) || Object.keys(patch).length === 0 || Object.prototype.hasOwnProperty.call(patch, '_id')) {
    throw new CloudBaseF09WriteUnconfirmedError();
  }
  return patch;
}

function assertConfirmedSdkResult(result: unknown): asserts result is Record<string, unknown> {
  if (!isRecord(result) || Boolean(result.code)) throw new CloudBaseF09WriteUnconfirmedError();
}

function isConfirmedSet(result: Record<string, unknown>, documentId: string): boolean {
  if (result.updated === 1) return true;
  if (result.updated !== 0 || !Array.isArray(result.upserted) || result.upserted.length !== 1) return false;
  const upserted: readonly unknown[] = result.upserted;
  const receipt = upserted[0];
  return isRecord(receipt) && receipt._id === documentId;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
