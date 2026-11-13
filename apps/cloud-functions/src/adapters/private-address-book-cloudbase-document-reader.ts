import type { Db } from '@cloudbase/database';
import type { PrivateAddressBookPhysicalCollection } from '../../../../packages/shared/src/contracts/private-address-book-record-store';

type DocumentReader = (
  collection: PrivateAddressBookPhysicalCollection,
  documentId: string,
) => Promise<unknown | null>;

/** Reads one candidate F09 document by _id using the pinned CloudBase Node SDK. */
export function createCloudBasePrivateAddressBookDocumentReader(
  database: Pick<Db, 'collection'>,
): DocumentReader {
  return async (collection, documentId) => {
    if (!isValidRead(collection, documentId)) throw new Error('INVALID_F09_DOCUMENT_READ');

    const result: unknown = await database.collection(collection).doc(documentId).get();
    if (!isRecord(result) || !Array.isArray(result.data) || result.data.length > 1) {
      throw new Error('INVALID_F09_DOCUMENT_READ_RESULT');
    }
    const data: readonly unknown[] = result.data;
    return data.length === 0 ? null : data[0];
  };
}

function isValidRead(collection: string, documentId: string): boolean {
  return (collection === 'f09_address_entries'
      || collection === 'f09_owner_controls'
      || collection === 'f09_command_idempotency')
    && typeof documentId === 'string'
    && documentId.trim().length > 0;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
