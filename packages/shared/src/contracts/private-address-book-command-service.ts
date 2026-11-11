import type {
  PrivateAddressBookAtomicCommandInput,
  PrivateAddressBookAtomicCommandPorts,
} from './private-address-book-atomic-command';
import type { PrivateAddressBookEntryDraft } from './private-address-book';
import type { PrivateAddressBookMutationPlan } from './private-address-book-mutation-plan';

export interface PrivateAddressBookOwnerAddressRecord {
  readonly addressId: string;
  readonly version: unknown;
  readonly draft: PrivateAddressBookEntryDraft;
}

export interface PrivateAddressBookDefaultPointerRecord {
  readonly defaultAddressId: unknown;
  readonly revision: unknown;
}

/**
 * Logical data ports for F09. The adapter must scope reads/writes to the
 * supplied trusted owner and supplied transaction; this interface alone does
 * not prove those guarantees or select a physical schema/SDK.
 */
export interface PrivateAddressBookCommandServicePorts<TTransaction>
  extends Omit<PrivateAddressBookAtomicCommandPorts<TTransaction>, 'applyCommand'> {
  /** Must return a fresh opaque ID; the service invokes it at most once per create call. */
  readonly createAddressId: () => string;
  readonly readOwnerDefaultPointer: (
    transaction: TTransaction,
    trustedOwnerScope: string,
  ) => Promise<PrivateAddressBookDefaultPointerRecord>;
  /** Return null for an address not found inside the trusted owner scope. */
  readonly readOwnerAddress: (
    transaction: TTransaction,
    trustedOwnerScope: string,
    addressId: string,
  ) => Promise<PrivateAddressBookOwnerAddressRecord | null>;
  /** Apply every mutation in the plan using the same transaction and owner scope. */
  readonly applyMutationPlan: (
    transaction: TTransaction,
    trustedOwnerScope: string,
    plan: Extract<PrivateAddressBookMutationPlan, { readonly kind: 'planned' }>,
  ) => Promise<void>;
}

interface PrivateAddressBookMutationSuccessPointerValue {
  readonly defaultPointerId: string | null;
  readonly defaultPointerRevision: number;
}

export type PrivateAddressBookMutationSuccessValue = PrivateAddressBookMutationSuccessPointerValue & (
  | { readonly addressId: string; readonly version: number; readonly deletedAddressId?: never }
  | { readonly deletedAddressId: string; readonly addressId?: never; readonly version?: never }
);

export const PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES = {
  addressVersionConflict: 'ADDRESS_VERSION_CONFLICT',
  defaultPointerRevisionConflict: 'DEFAULT_POINTER_REVISION_CONFLICT',
  addressNotFound: 'ADDRESS_NOT_FOUND',
  addressVersionExhausted: 'ADDRESS_VERSION_EXHAUSTED',
  defaultPointerRevisionExhausted: 'DEFAULT_POINTER_REVISION_EXHAUSTED',
  invalidMutationState: 'INVALID_MUTATION_STATE',
} as const;

export type PrivateAddressBookCommandServiceInput = PrivateAddressBookAtomicCommandInput;
