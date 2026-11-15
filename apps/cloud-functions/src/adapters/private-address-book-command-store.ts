import { executePrivateAddressBookCommand } from '../../../../packages/shared/src/application/private-address-book-command-service';
import type {
  PrivateAddressBookCommandServicePorts,
  PrivateAddressBookOwnerAddressRecord,
} from '../../../../packages/shared/src/contracts/private-address-book-command-service';
import type {
  PrivateAddressBookPhysicalAdapterDependencies,
  PrivateAddressBookPhysicalAdapterInput,
} from '../../../../packages/shared/src/contracts/private-address-book-record-store';
import {
  createPrivateAddressBookAddressId,
  createPrivateAddressBookWriteFenceId,
} from './private-address-book-address-id';
import { createPrivateAddressBookOwnerControlDocumentId } from './private-address-book-owner-control-id';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN } from './private-address-book-cloudbase-transaction-runner';
import {
  createPrivateAddressBookAddressDocument,
  parsePrivateAddressBookAddressDocument,
  parsePrivateAddressBookIdempotencyDocument,
  parsePrivateAddressBookOwnerControlDocument,
} from './private-address-book-documents';

const ADDRESS_COLLECTION = 'f09_address_entries' as const;
const OWNER_CONTROL_COLLECTION = 'f09_owner_controls' as const;
const IDEMPOTENCY_COLLECTION = 'f09_command_idempotency' as const;
type ValidatedOwnerAddressRecord = PrivateAddressBookOwnerAddressRecord & { readonly createdAt: number };

/**
 * Connects the existing shared F09 command service to an injected transaction store.
 * This adapter fixes the candidate document mapping only; the store must still prove
 * SDK/session terminal states, atomicity, and unknown-result handling before use.
 */
export async function executePrivateAddressBookWithPhysicalStore<TTransaction extends object>(
  input: PrivateAddressBookPhysicalAdapterInput,
  dependencies: PrivateAddressBookPhysicalAdapterDependencies<TTransaction>,
) {
  // trustedOwnerScope must already come from an authenticated server boundary; this adapter does not authenticate.
  const accountId = dependencies.resolveAccountId(input.trustedOwnerScope);
  if (!isNonblankString(accountId)) throw new Error('INVALID_F09_PHYSICAL_ADAPTER_CONTEXT');
  const ownerControlId = (dependencies.deriveOwnerControlDocumentId
    ?? createPrivateAddressBookOwnerControlDocumentId)(accountId);
  if (!isNonblankString(ownerControlId)) throw new Error('INVALID_F09_PHYSICAL_ADAPTER_CONTEXT');
  const writeFenceId = (dependencies.createWriteFenceId ?? createPrivateAddressBookWriteFenceId)();
  if (!isNonblankString(writeFenceId)) throw new Error('INVALID_F09_PHYSICAL_ADAPTER_CONTEXT');
  let allocatedCreateAtMs: number | undefined;
  const createdAtByTransaction = new WeakMap<TTransaction, Map<string, number>>();
  const pointerTargetByTransaction = new WeakMap<
    TTransaction,
    { readonly addressId: string; readonly record: ValidatedOwnerAddressRecord | null }
  >();

  const ports: Omit<PrivateAddressBookCommandServicePorts<TTransaction>, 'applyCommand'> = {
    sha256Utf8Hex: dependencies.sha256Utf8Hex,
    createAddressId: dependencies.createAddressId ?? createPrivateAddressBookAddressId,
    runAtomic: (work) => dependencies.runAtomic(async (transaction) => {
      createdAtByTransaction.delete(transaction);
      pointerTargetByTransaction.delete(transaction);
      return work(transaction);
    }),
    claimIdempotency: async (transaction, claim) => {
      const existing = await dependencies.getDocument(
        transaction,
        IDEMPOTENCY_COLLECTION,
        claim.documentId,
      );
      if (existing !== null) {
        const parsed = parsePrivateAddressBookIdempotencyDocument(existing);
        return {
          kind: 'existing',
          outcome: parsed === null || parsed._id !== claim.documentId
            ? { payloadDigest: null, originalResult: null }
            : { payloadDigest: parsed.payloadDigest, originalResult: parsed.originalResult },
        };
      }

      // This incomplete claim exists only inside the transaction until the exact result is saved.
      // An add conflict/error escapes; this adapter never reads back after an uncertain operation.
      await dependencies.addDocument(transaction, IDEMPOTENCY_COLLECTION, {
        _id: claim.documentId,
        payloadDigest: claim.payloadDigest,
      });
      return { kind: 'claimed' };
    },
    saveOriginalResult: async (transaction, resultInput) => {
      const parsed = parsePrivateAddressBookIdempotencyDocument({
        _id: resultInput.documentId,
        payloadDigest: resultInput.payloadDigest,
        originalResult: resultInput.result,
      });
      if (parsed === null) throw new Error('INVALID_F09_IDEMPOTENCY_RESULT');
      await dependencies.updateDocument(
        transaction,
        IDEMPOTENCY_COLLECTION,
        resultInput.documentId,
        { payloadDigest: parsed.payloadDigest, originalResult: parsed.originalResult },
      );
    },
    readOwnerDefaultPointer: async (transaction) => {
      const result = await readOwnerPointer(transaction, dependencies, ownerControlId, accountId);
      if (result.pointerTarget !== null) {
        pointerTargetByTransaction.set(transaction, result.pointerTarget);
      }
      return result.pointer;
    },
    readOwnerAddress: async (transaction, _scope, addressId) => {
      const pointerTarget = pointerTargetByTransaction.get(transaction);
      const record = pointerTarget?.addressId === addressId
        ? pointerTarget.record
        : await readOwnedAddress(transaction, dependencies, accountId, addressId);
      if (record !== null) {
        const addressTimes = createdAtByTransaction.get(transaction) ?? new Map<string, number>();
        addressTimes.set(addressId, record.createdAt);
        createdAtByTransaction.set(transaction, addressTimes);
      }
      return record;
    },
    applyMutationPlan: async (transaction, _scope, plan) => {
      const pointerId = plan.defaultPointer.defaultAddressId;
      const ownerControl = parsePrivateAddressBookOwnerControlDocument({
        _id: ownerControlId,
        accountId,
        defaultAddressId: pointerId,
        defaultPointerRevision: plan.defaultPointer.revision,
        writeFenceId,
      });
      if (ownerControl === null) throw new Error('INVALID_F09_OWNER_CONTROL_STATE');

      if (plan.address.kind === 'delete') {
        await dependencies.deleteDocument(transaction, ADDRESS_COLLECTION, plan.address.addressId);
      } else {
        const createdAt = plan.address.kind === 'create'
          ? allocatedCreateAtMs ??= dependencies.createAddressCreatedAtMs()
          : createdAtByTransaction.get(transaction)?.get(plan.address.addressId);
        if (createdAt === undefined) throw new Error('INVALID_F09_ADDRESS_STATE');
        const addressRecord = createPrivateAddressBookAddressDocument(
          plan.address.addressId,
          accountId,
          plan.address.version,
          plan.address.draft,
          createdAt,
        );
        if (addressRecord === null) throw new Error('INVALID_F09_ADDRESS_STATE');
        if (plan.address.kind === 'create') {
          await dependencies.addDocument(transaction, ADDRESS_COLLECTION, addressRecord);
        } else {
          await dependencies.updateDocument(transaction, ADDRESS_COLLECTION, addressRecord._id, {
            accountId: addressRecord.accountId,
            version: addressRecord.version,
            ...plan.address.draft,
          });
        }
      }

      await dependencies.setDocument(
        transaction,
        OWNER_CONTROL_COLLECTION,
        ownerControlId,
        ownerControl,
      );
    },
  };

  try {
    return await executePrivateAddressBookCommand(input, ports);
  } catch (error) {
    if (hasErrorCode(error, CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN)) {
      return {
        kind: 'unknown',
        result: { status: 'unknown', requestId: input.requestId },
      };
    }
    throw error;
  }
}

function hasErrorCode(input: unknown, expectedCode: string): boolean {
  return typeof input === 'object'
    && input !== null
    && !Array.isArray(input)
    && (input as Record<string, unknown>).code === expectedCode;
}

async function readOwnerPointer<TTransaction extends object>(
  transaction: TTransaction,
  dependencies: PrivateAddressBookPhysicalAdapterDependencies<TTransaction>,
  ownerControlId: string,
  accountId: string,
) {
  const stored = await dependencies.getDocument(transaction, OWNER_CONTROL_COLLECTION, ownerControlId);
  if (stored === null) {
    return { pointer: { defaultAddressId: null, revision: 0 }, pointerTarget: null };
  }
  const control = parsePrivateAddressBookOwnerControlDocument(stored);
  if (control === null || control._id !== ownerControlId || control.accountId !== accountId) {
    return { pointer: { defaultAddressId: undefined, revision: undefined }, pointerTarget: null };
  }
  if (control.defaultAddressId === null) {
    return {
      pointer: { defaultAddressId: null, revision: control.defaultPointerRevision },
      pointerTarget: null,
    };
  }
  const pointerTargetStored = await dependencies.getDocument(
    transaction,
    ADDRESS_COLLECTION,
    control.defaultAddressId,
  );
  const pointerTarget = parsePrivateAddressBookAddressDocument(pointerTargetStored);
  if (
    pointerTarget === null
    || pointerTarget._id !== control.defaultAddressId
    || pointerTarget.accountId !== accountId
  ) {
    return {
      pointer: { defaultAddressId: undefined, revision: undefined },
      pointerTarget: { addressId: control.defaultAddressId, record: null },
    };
  }
  return {
    pointer: {
      defaultAddressId: control.defaultAddressId,
      revision: control.defaultPointerRevision,
    },
    pointerTarget: {
      addressId: control.defaultAddressId,
      record: toOwnerAddress(pointerTarget),
    },
  };
}

async function readOwnedAddress<TTransaction extends object>(
  transaction: TTransaction,
  dependencies: PrivateAddressBookPhysicalAdapterDependencies<TTransaction>,
  accountId: string,
  addressId: string,
) {
  const stored = await dependencies.getDocument(transaction, ADDRESS_COLLECTION, addressId);
  if (stored === null) return null;
  const address = parsePrivateAddressBookAddressDocument(stored);
  if (address === null || address._id !== addressId) throw new Error('INVALID_F09_ADDRESS_RECORD');
  if (address.accountId !== accountId) return null;
  return toOwnerAddress(address);
}

function toOwnerAddress(address: NonNullable<ReturnType<typeof parsePrivateAddressBookAddressDocument>>) {
  return {
    addressId: address._id,
    version: address.version,
    createdAt: address.createdAt,
    draft: {
      contact: address.contact,
      phone: address.phone,
      community: address.community,
      detailAddress: address.detailAddress,
      remark: address.remark,
    },
  };
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
