import type { IdempotencySha256Utf8Hex } from './idempotency';
import type { PrivateAddressBookCommandServiceInput } from './private-address-book-command-service';

export type PrivateAddressBookPhysicalCollection =
  | 'f09_address_entries'
  | 'f09_owner_controls'
  | 'f09_command_idempotency';

/** SDK-neutral transaction operations for the SP08 physical adapter seam. */
export interface PrivateAddressBookPhysicalDocumentStore<TTransaction extends object> {
  /**
   * Must use one transaction/session. The callback may be re-entered only after every
   * prior session and SDK Promise has a proven terminal state; if termination is unknown,
   * reject and do not invoke the callback again. Wrapper fulfillment alone is insufficient.
   */
  runAtomic<TValue>(work: (transaction: TTransaction) => Promise<TValue>): Promise<TValue>;
  /** Returns null only for a confirmed missing record; errors must reject. */
  getDocument(
    transaction: TTransaction,
    collection: PrivateAddressBookPhysicalCollection,
    documentId: string,
  ): Promise<unknown | null>;
  /** Resolves only after one insert is confirmed; duplicate or uncertain results must reject. */
  addDocument(
    transaction: TTransaction,
    collection: PrivateAddressBookPhysicalCollection,
    record: object,
  ): Promise<void>;
  /** Writes a complete record at the supplied record ID; transaction implementation owns its semantics. */
  setDocument(
    transaction: TTransaction,
    collection: PrivateAddressBookPhysicalCollection,
    documentId: string,
    record: object,
  ): Promise<void>;
  /** Updates an existing record only; missing or uncertain results must reject. */
  updateDocument(
    transaction: TTransaction,
    collection: PrivateAddressBookPhysicalCollection,
    documentId: string,
    patch: object,
  ): Promise<void>;
  /** Deletes one record; uncertain results must reject. */
  deleteDocument(
    transaction: TTransaction,
    collection: PrivateAddressBookPhysicalCollection,
    documentId: string,
  ): Promise<void>;
}

/** Trusted, deterministic inputs needed to map logical owner scope to candidate physical records. */
export interface PrivateAddressBookPhysicalAdapterDependencies<TTransaction extends object>
  extends PrivateAddressBookPhysicalDocumentStore<TTransaction> {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  /** Optional override for deterministic tests; the Node adapter supplies its built-in generator by default. */
  readonly createAddressId?: () => string;
  /** Server clock candidate used only for address creation; value must be Unix epoch milliseconds. */
  readonly createAddressCreatedAtMs: () => number;
  /** Optional deterministic test override; the Node adapter generates one per command by default. */
  readonly createWriteFenceId?: () => string;
  /** Must map only a server-derived trusted scope; never read from command payload. */
  readonly resolveAccountId: (trustedOwnerScope: string) => string;
  /** Optional deterministic test override; the Node adapter supplies the accepted local candidate by default. */
  readonly deriveOwnerControlDocumentId?: (accountId: string) => string;
}

export type PrivateAddressBookPhysicalAdapterInput = PrivateAddressBookCommandServiceInput;
