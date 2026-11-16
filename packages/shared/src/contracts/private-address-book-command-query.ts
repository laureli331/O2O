import type { IdempotencySha256Utf8Hex } from './idempotency';
import type { PrivateAddressBookIdempotencyOutcome } from './private-address-book-atomic-command';
import type { CommandResult } from './result';

export interface PrivateAddressBookOriginalCommandQueryInput {
  /** Must come from the trusted server-side identity adapter. */
  readonly trustedOwnerScope: string;
  /** Original request ID, used only when no persisted outcome is available. */
  readonly requestId: string;
  /** Original operation key; this is not an authorization credential. */
  readonly operationKey: string;
  /** Original F09 operation payload, validated again before lookup. */
  readonly command: unknown;
}

export interface PrivateAddressBookOriginalCommandQueryPorts {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  /**
   * Performs one owner-scoped read by the server-derived deterministic claim ID.
   * This port must not create, update, or otherwise mutate state.
   */
  readonly readIdempotencyOutcome: (
    trustedOwnerScope: string,
    documentId: string,
  ) => Promise<PrivateAddressBookIdempotencyOutcome | null>;
}

export type PrivateAddressBookOriginalCommandQueryOutcome =
  | { readonly kind: 'found'; readonly result: CommandResult<unknown> }
  | { readonly kind: 'unknown'; readonly result: Extract<CommandResult<unknown>, { readonly status: 'unknown' }> }
  | { readonly kind: 'rejected'; readonly reason: 'payload-mismatch' }
  | {
    readonly kind: 'invalid';
    readonly reason:
      | 'invalid-trusted-owner-scope'
      | 'invalid-request-id'
      | 'invalid-claim-input'
      | 'invalid-command'
      | 'invalid-command-digest'
      | 'invalid-existing-outcome';
  };
