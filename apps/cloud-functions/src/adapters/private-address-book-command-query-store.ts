import type { PrivateAddressBookPhysicalCollection } from '../../../../packages/shared/src/contracts/private-address-book-record-store';
import type { PrivateAddressBookOriginalCommandQueryPorts } from '../../../../packages/shared/src/contracts/private-address-book-command-query';
import {
  parsePrivateAddressBookIdempotencyDocument,
} from './private-address-book-documents';

const IDEMPOTENCY_COLLECTION = 'f09_command_idempotency' as const;

export type PrivateAddressBookIdempotencyDocumentReader = (
  collection: PrivateAddressBookPhysicalCollection,
  documentId: string,
) => Promise<unknown | null>;

/**
 * Adapts one independent read into the shared original-command query port.
 * It does not authenticate the supplied owner scope; the caller must pass only
 * a server-derived scope, which the shared query binds into the deterministic ID.
 */
export function createPrivateAddressBookOriginalCommandQueryPorts(
  readDocument: PrivateAddressBookIdempotencyDocumentReader,
): Pick<PrivateAddressBookOriginalCommandQueryPorts, 'readIdempotencyOutcome'> {
  return {
    readIdempotencyOutcome: async (trustedOwnerScope, documentId) => {
      if (!isNonblankString(trustedOwnerScope) || !isNonblankString(documentId)) {
        throw new Error('INVALID_F09_IDEMPOTENCY_QUERY_INPUT');
      }

      const stored = await readDocument(IDEMPOTENCY_COLLECTION, documentId);
      if (stored === null) return null;

      const parsed = parsePrivateAddressBookIdempotencyDocument(stored);
      if (parsed === null || parsed._id !== documentId) {
        throw new Error('INVALID_F09_IDEMPOTENCY_QUERY_RECORD');
      }
      return {
        payloadDigest: parsed.payloadDigest,
        originalResult: parsed.originalResult,
      };
    },
  };
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
