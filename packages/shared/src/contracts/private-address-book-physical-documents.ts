import type { PrivateAddressBookEntryDraft } from './private-address-book';
import type { PrivateAddressBookMutationSuccessValue } from './private-address-book-command-service';
import type { CommandResult } from './result';

/** Local SP08 physical-record candidate; this is not a CloudBase API type. */
export type PrivateAddressBookAddressDocument = Readonly<{
  _id: string;
  accountId: string;
  version: number;
  /** Candidate server-created Unix epoch milliseconds; SDK/database representation is unverified. */
  createdAt: number;
}> & PrivateAddressBookEntryDraft;

/** Owner-scoped control-record candidate for default-pointer state. */
export interface PrivateAddressBookOwnerControlDocument {
  readonly _id: string;
  readonly accountId: string;
  readonly defaultAddressId: string | null;
  readonly defaultPointerRevision: number;
  readonly writeFenceId: string;
}

/** Persisted replay-record candidate. The key and address draft are not stored. */
export interface PrivateAddressBookIdempotencyDocument {
  readonly _id: string;
  readonly payloadDigest: string;
  readonly originalResult: CommandResult<PrivateAddressBookMutationSuccessValue>;
}
