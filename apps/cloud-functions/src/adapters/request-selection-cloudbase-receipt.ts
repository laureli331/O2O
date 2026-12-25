import type { RequestSelectionWritePorts } from '../../../../packages/shared/src/application/request-selection-service';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { readCloudBaseTransactionDocument, type CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import type { CloudBaseF09Transaction } from './private-address-book-cloudbase-transaction-runner';

type SelectionReceipt = Parameters<RequestSelectionWritePorts<CloudBaseF09Transaction>['insertOriginal']>[2];
type ReceiptTransaction = CloudBaseF09Transaction & {
  collection(name: string): { add(data: object): Promise<unknown> };
};

const FIELDS = ['accountId', 'objectId', 'requestId', 'digest', 'round', 'transactionId'] as const;

export function createCloudBaseRequestSelectionReceiptInsert(collection: string) {
  if (collection !== 'sp08_selection_receipts') throw new Error('SELECTION_INVALID_RECEIPT_COLLECTION');
  return async (transaction: ReceiptTransaction, claimId: string, receipt: SelectionReceipt): Promise<void> => {
    if (typeof claimId !== 'string' || claimId.trim().length === 0) throw new Error('SELECTION_INVALID_RECEIPT_KEY');
    const record: Record<string, unknown> = { _id: claimId };
    for (const field of FIELDS) record[field] = receipt[field];
    if (receipt.applicationVersion !== undefined || receipt.applicationRevisionId !== undefined) {
      if (!Number.isSafeInteger(receipt.applicationVersion) || (receipt.applicationVersion ?? 0) < 1
        || typeof receipt.applicationRevisionId !== 'string' || !receipt.applicationRevisionId.trim()) throw new Error('SELECTION_INVALID_RECEIPT_VERSION');
      record.applicationVersion = receipt.applicationVersion;
      record.applicationRevisionId = receipt.applicationRevisionId;
    }
    const result: unknown = await transaction.collection(collection).add(record);
    const confirmed = requireSingleDocumentAddReceipt(result, 'transaction');
    if (confirmed.documentId !== claimId) throw new Error('SELECTION_RECEIPT_UNCONFIRMED');
  };
}

/** Read the stable receipt key exactly once in the caller's transaction. */
export async function readCloudBaseRequestSelectionReceipt(
  transaction: CloudBaseDocumentReadPort,
  claimId: string,
): Promise<unknown | null> {
  if (typeof claimId !== 'string' || claimId.trim().length === 0) throw new Error('SELECTION_INVALID_RECEIPT_KEY');
  const record = await readCloudBaseTransactionDocument(transaction, 'sp08_selection_receipts', claimId);
  if (record === null) return null;
  if (typeof record !== 'object' || record === null || Array.isArray(record)
    || !Object.prototype.hasOwnProperty.call(record, '_id') || record._id !== claimId) {
    throw new Error('SELECTION_INVALID_RECEIPT_READ_RESULT');
  }
  const projected: Record<string, unknown> = { _id: claimId };
  for (const field of FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) throw new Error('SELECTION_INVALID_RECEIPT_READ_RESULT');
    projected[field] = record[field];
  }
  const hasVersion = Object.hasOwn(record, 'applicationVersion');
  if (hasVersion !== Object.hasOwn(record, 'applicationRevisionId')) throw new Error('SELECTION_INVALID_RECEIPT_READ_RESULT');
  if (hasVersion) {
    if (typeof record.applicationVersion !== 'number' || !Number.isSafeInteger(record.applicationVersion) || record.applicationVersion < 1
      || typeof record.applicationRevisionId !== 'string' || !record.applicationRevisionId.trim()) throw new Error('SELECTION_INVALID_RECEIPT_READ_RESULT');
    projected.applicationVersion = record.applicationVersion;
    projected.applicationRevisionId = record.applicationRevisionId;
  }
  return projected;
}
