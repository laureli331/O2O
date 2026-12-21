import type { PrivateAddressBookPhysicalCollection } from '../../../../packages/shared/src/contracts/private-address-book-record-store';

export interface CloudBaseDocumentReadPort {
  collection(name: string): { doc(documentId: string): { get(): Promise<unknown> } };
}

export interface CloudBaseTransactionDocumentPort extends CloudBaseDocumentReadPort {
  getTransactionId(): string;
  collection(name: string): {
    add(data: object): Promise<unknown>;
    doc(documentId: string): {
      get(): Promise<unknown>;
      set(data: object): Promise<unknown>;
      update(data: object): Promise<unknown>;
      remove(): Promise<unknown>;
    };
  };
}

/** Reads one F09 document through the supplied CloudBase transaction object. */
export async function readPrivateAddressBookDocumentInCloudBaseTransaction(
  transaction: CloudBaseTransactionDocumentPort,
  collection: PrivateAddressBookPhysicalCollection,
  documentId: string,
): Promise<unknown | null> {
  if (!isValidRead(transaction, collection, documentId)) throw new Error('INVALID_F09_TRANSACTION_DOCUMENT_READ');

  return readCloudBaseTransactionDocument(transaction, collection, documentId);
}

export async function readCloudBaseTransactionDocument(
  transaction: CloudBaseDocumentReadPort,
  collection: string,
  documentId: string,
): Promise<Record<string, unknown> | null> {
  const result: unknown = await transaction.collection(collection).doc(documentId).get();
  if (!isRecord(result) || !Object.prototype.hasOwnProperty.call(result, 'data')) {
    throw new Error('INVALID_F09_TRANSACTION_DOCUMENT_READ_RESULT');
  }
  if ('code' in result && result.code) throw new Error('INVALID_F09_TRANSACTION_DOCUMENT_READ_RESULT');
  const data: unknown = result.data;
  if (data === null) return null;
  if (!isRecord(data)) throw new Error('INVALID_F09_TRANSACTION_DOCUMENT_READ_RESULT');
  return data;
}

function isValidRead(
  transaction: CloudBaseTransactionDocumentPort,
  collection: string,
  documentId: string,
): boolean {
  const transactionId: unknown = transaction.getTransactionId();
  return typeof transactionId === 'string'
    && transactionId.trim().length > 0
    && (collection === 'f09_address_entries'
      || collection === 'f09_owner_controls'
      || collection === 'f09_command_idempotency')
    && typeof documentId === 'string'
    && documentId.trim().length > 0;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
