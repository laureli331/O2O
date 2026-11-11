import {
  applyPrivateAddressBookDefaultOnSave,
  clearPrivateAddressBookDefaultOnDelete,
  compareExpectedVersion,
  parsePrivateAddressBookDefaultPointer,
  type PrivateAddressBookDefaultPointer,
  type PrivateAddressBookEntryDraft,
} from './private-address-book';
import type { PrivateAddressBookCommand } from './private-address-book-command-digest';

interface PrivateAddressBookMutationPlanSharedInput {
  readonly defaultPointer: {
    readonly defaultAddressId: unknown;
    readonly revision: unknown;
  };
}

type PrivateAddressBookCurrentEntry = {
  readonly addressId: string;
  readonly version: unknown;
  readonly draft: PrivateAddressBookEntryDraft;
};

export type PrivateAddressBookMutationPlanInput = PrivateAddressBookMutationPlanSharedInput & (
  | {
    readonly command: Extract<PrivateAddressBookCommand, { readonly operation: 'create' }>;
    readonly currentAddress: null;
    /** Opaque ID allocated once by the command service and reused across callback retries. */
    readonly newAddressId: string;
  }
  | {
    readonly command: Exclude<PrivateAddressBookCommand, { readonly operation: 'create' }>;
    /** Owner-scoped state supplied by the caller; this planner does not prove ownership. */
    readonly currentAddress: PrivateAddressBookCurrentEntry | null;
  }
);

export type PrivateAddressBookAddressMutationPlan =
  | { readonly kind: 'create'; readonly addressId: string; readonly version: 1; readonly draft: PrivateAddressBookEntryDraft }
  | { readonly kind: 'update'; readonly addressId: string; readonly version: number; readonly draft: PrivateAddressBookEntryDraft }
  | { readonly kind: 'delete'; readonly addressId: string };

export type PrivateAddressBookMutationPlan =
  | {
    readonly kind: 'planned';
    readonly address: PrivateAddressBookAddressMutationPlan;
    readonly defaultPointer: PrivateAddressBookDefaultPointer & { readonly revision: number };
  }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'conflict'; readonly target: 'address-version' | 'default-pointer-revision' }
  | { readonly kind: 'invalid-state'; readonly target: 'address-id' | 'address-version' | 'default-pointer' | 'default-pointer-revision' | 'new-address-id' }
  | { readonly kind: 'revision-exhausted'; readonly target: 'address-version' | 'default-pointer-revision' };

/**
 * Plans the confirmed F09 address/version/default-pointer state transition.
 * It performs no I/O, ownership check, persistence, result encoding, or
 * CloudBase-specific work. The caller must provide owner-scoped records and
 * apply the returned mutations atomically; create IDs must remain stable if a
 * transaction callback is retried.
 */
export function planPrivateAddressBookCommandMutation(
  input: PrivateAddressBookMutationPlanInput,
): PrivateAddressBookMutationPlan {
  const pointerShape = parsePrivateAddressBookDefaultPointer({
    defaultAddressId: input.defaultPointer.defaultAddressId,
  });
  if (!pointerShape.ok) {
    return { kind: 'invalid-state', target: 'default-pointer' };
  }

  const pointerRevision = input.defaultPointer.revision;
  if (typeof pointerRevision !== 'number' || !Number.isSafeInteger(pointerRevision) || pointerRevision < 0) {
    return { kind: 'invalid-state', target: 'default-pointer-revision' };
  }

  if (input.command.operation === 'create') {
    if (!('newAddressId' in input)
      || typeof input.newAddressId !== 'string'
      || input.newAddressId.trim().length === 0) {
      return { kind: 'invalid-state', target: 'new-address-id' };
    }
    if (input.currentAddress !== null || input.newAddressId === pointerShape.value.defaultAddressId) {
      return { kind: 'invalid-state', target: 'new-address-id' };
    }
    let nextPointer = pointerShape.value;
    if (input.command.payload.makeDefault) {
      if (!('expectedDefaultPointerRevision' in input.command)
        || input.command.expectedDefaultPointerRevision !== pointerRevision) {
        return { kind: 'conflict', target: 'default-pointer-revision' };
      }
      nextPointer = applyPrivateAddressBookDefaultOnSave(
        pointerShape.value,
        input.newAddressId,
        true,
      );
    }
    const pointerChanged = nextPointer.defaultAddressId !== pointerShape.value.defaultAddressId;
    if (pointerChanged && pointerRevision === Number.MAX_SAFE_INTEGER) {
      return { kind: 'revision-exhausted', target: 'default-pointer-revision' };
    }
    return {
      kind: 'planned',
      address: {
        kind: 'create',
        addressId: input.newAddressId,
        version: 1,
        draft: input.command.payload.draft,
      },
      defaultPointer: {
        ...nextPointer,
        revision: pointerRevision + (pointerChanged ? 1 : 0),
      },
    };
  }

  if (input.currentAddress === null) {
    return { kind: 'not-found' };
  }
  if (typeof input.currentAddress.addressId !== 'string' || input.currentAddress.addressId.trim().length === 0) {
    return { kind: 'invalid-state', target: 'address-id' };
  }
  if (input.currentAddress.addressId !== input.command.payload.addressId) {
    return { kind: 'invalid-state', target: 'address-id' };
  }
  if (typeof input.currentAddress.version !== 'number'
    || !Number.isSafeInteger(input.currentAddress.version)
    || input.currentAddress.version < 1) {
    return { kind: 'invalid-state', target: 'address-version' };
  }

  const versionCheck = compareExpectedVersion(input.command.expectedVersion, input.currentAddress.version);
  if (versionCheck.kind === 'conflict') {
    return { kind: 'conflict', target: 'address-version' };
  }
  if (versionCheck.kind !== 'matches') {
    return { kind: 'invalid-state', target: 'address-version' };
  }
  const currentVersion = input.currentAddress.version as number;
  if (input.command.expectedDefaultPointerRevision !== pointerRevision) {
    return { kind: 'conflict', target: 'default-pointer-revision' };
  }

  let nextPointer = pointerShape.value;
  let address: PrivateAddressBookAddressMutationPlan;
  if (input.command.operation === 'update') {
    if (currentVersion === Number.MAX_SAFE_INTEGER) {
      return { kind: 'revision-exhausted', target: 'address-version' };
    }
    nextPointer = applyPrivateAddressBookDefaultOnSave(
      pointerShape.value,
      input.currentAddress.addressId,
      input.command.payload.makeDefault,
    );
    address = {
      kind: 'update',
      addressId: input.currentAddress.addressId,
      version: currentVersion + 1,
      draft: input.command.payload.draft,
    };
  } else {
    nextPointer = clearPrivateAddressBookDefaultOnDelete(pointerShape.value, input.currentAddress.addressId);
    address = { kind: 'delete', addressId: input.currentAddress.addressId };
  }

  const pointerChanged = nextPointer.defaultAddressId !== pointerShape.value.defaultAddressId;
  if (pointerChanged && pointerRevision === Number.MAX_SAFE_INTEGER) {
    return { kind: 'revision-exhausted', target: 'default-pointer-revision' };
  }
  return {
    kind: 'planned',
    address,
    defaultPointer: {
      ...nextPointer,
      revision: pointerRevision + (pointerChanged ? 1 : 0),
    },
  };
}
