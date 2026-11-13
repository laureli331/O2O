import type { IdempotencySha256Utf8Hex } from './idempotency';
import type { PrivateAddressBookCommand } from './private-address-book-command-digest';
import type { CommandResult } from './result';

export interface PrivateAddressBookIdempotencyOutcome {
  readonly payloadDigest: unknown;
  readonly originalResult: unknown;
}

export type ClaimPrivateAddressBookIdempotencyResult =
  | { readonly kind: 'claimed' }
  | { readonly kind: 'existing'; readonly outcome: PrivateAddressBookIdempotencyOutcome };

export interface PrivateAddressBookCommandMutationInput {
  /** Supplied by the trusted server identity adapter; never read from the command. */
  readonly trustedOwnerScope: string;
  readonly requestId: string;
  readonly operationKey: string;
  readonly idempotencyDocumentId: string;
  readonly payloadDigest: string;
  readonly command: PrivateAddressBookCommand;
}

export interface PrivateAddressBookAtomicCommandPorts<TTransaction> {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  /**
   * The adapter may invoke the callback more than once after a transaction conflict.
   * Each invocation must use its own transaction context; callback code may not perform
   * external side effects and must be safe to re-enter.
   */
  runAtomic<TValue>(work: (transaction: TTransaction) => Promise<TValue>): Promise<TValue>;
  /** Atomically claims the deterministic ID or returns the already committed outcome. */
  claimIdempotency(
    transaction: TTransaction,
    input: { readonly documentId: string; readonly payloadDigest: string },
  ): Promise<ClaimPrivateAddressBookIdempotencyResult>;
  /**
   * Invokes the shared F09 operation logic. That shared application operation must check
   * address and default-pointer revisions and write address/default-pointer state only
   * through the supplied transaction. Platform adapters perform I/O only and must not
   * move these business rules out of packages/shared.
   */
  applyCommand(
    transaction: TTransaction,
    input: PrivateAddressBookCommandMutationInput,
  ): Promise<CommandResult<unknown>>;
  /** Stores the exact validated result under the claim in the same transaction. */
  saveOriginalResult(
    transaction: TTransaction,
    input: { readonly documentId: string; readonly payloadDigest: string; readonly result: CommandResult<unknown> },
  ): Promise<void>;
}

export type PrivateAddressBookAtomicCommandOutcome =
  | { readonly kind: 'executed'; readonly result: CommandResult<unknown> }
  | { readonly kind: 'replayed'; readonly result: CommandResult<unknown> }
  | { readonly kind: 'unknown'; readonly result: Extract<CommandResult<unknown>, { readonly status: 'unknown' }> }
  | { readonly kind: 'rejected'; readonly reason: 'payload-mismatch' }
  | {
    readonly kind: 'invalid';
    readonly reason:
      | 'invalid-trusted-owner-scope'
      | 'invalid-request-id'
      | 'invalid-command'
      | 'invalid-claim-input'
      | 'invalid-command-digest'
      | 'invalid-existing-outcome';
  };

export interface PrivateAddressBookAtomicCommandInput {
  /** Server-derived logical owner scope; physical account-key mapping remains external. */
  readonly trustedOwnerScope: string;
  readonly requestId: string;
  readonly operationKey: string;
  readonly command: unknown;
}
