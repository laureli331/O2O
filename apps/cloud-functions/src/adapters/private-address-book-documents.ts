import {
  isPrivateAddressBookAddressId,
  parsePrivateAddressBookEntryDraft,
  type PrivateAddressBookEntryDraft,
} from '../../../../packages/shared/src/contracts/private-address-book';
import { parseCommandResult } from '../../../../packages/shared/src/contracts/result';
import type { PrivateAddressBookMutationSuccessValue } from '../../../../packages/shared/src/contracts/private-address-book-command-service';
import type {
  PrivateAddressBookAddressDocument,
  PrivateAddressBookIdempotencyDocument,
  PrivateAddressBookOwnerControlDocument,
} from '../../../../packages/shared/src/contracts/private-address-book-physical-documents';

const ADDRESS_FIELDS = ['_id', 'accountId', 'version', 'createdAt', 'contact', 'phone', 'community', 'detailAddress', 'remark'];
const OWNER_CONTROL_FIELDS = ['_id', 'accountId', 'defaultAddressId', 'defaultPointerRevision', 'writeFenceId'];
const IDEMPOTENCY_FIELDS = ['_id', 'payloadDigest', 'originalResult'];

/** Encodes only the accepted local address document shape. Performs no I/O or authorization. */
export function createPrivateAddressBookAddressDocument(
  addressId: unknown,
  accountId: unknown,
  version: unknown,
  draftInput: unknown,
  createdAt: unknown,
): PrivateAddressBookAddressDocument | null {
  if (!isPrivateAddressBookAddressId(addressId) || !isNonblankString(accountId)) return null;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return null;
  if (typeof createdAt !== 'number' || !Number.isSafeInteger(createdAt) || createdAt < 0) return null;
  const draft = parsePrivateAddressBookEntryDraft(draftInput);
  if (!draft.ok) return null;
  return { _id: addressId, accountId, version, createdAt, ...draft.value };
}

/** Narrows an unknown stored address and rejects malformed or noncanonical state. */
export function parsePrivateAddressBookAddressDocument(
  input: unknown,
): PrivateAddressBookAddressDocument | null {
  if (!isRecord(input) || !hasExactKeys(input, ADDRESS_FIELDS)) return null;
  if (!isPrivateAddressBookAddressId(input._id) || !isNonblankString(input.accountId)) return null;
  if (typeof input.version !== 'number' || !Number.isSafeInteger(input.version) || input.version < 1) return null;
  if (typeof input.createdAt !== 'number' || !Number.isSafeInteger(input.createdAt) || input.createdAt < 0) return null;
  const draft = parsePrivateAddressBookEntryDraft(readDraftFields(input));
  if (!draft.ok || !matchesDraft(input, draft.value)) return null;
  return {
    _id: input._id,
    accountId: input.accountId,
    version: input.version,
    createdAt: input.createdAt,
    ...draft.value,
  };
}

/** Narrows owner control state without asserting that the pointer target exists or is owned. */
export function parsePrivateAddressBookOwnerControlDocument(
  input: unknown,
): PrivateAddressBookOwnerControlDocument | null {
  if (!isRecord(input) || !hasExactKeys(input, OWNER_CONTROL_FIELDS)) return null;
  if (!isNonblankString(input._id) || !isNonblankString(input.accountId) || !isNonblankString(input.writeFenceId)) {
    return null;
  }
  if (
    input.defaultAddressId !== null
    && !isPrivateAddressBookAddressId(input.defaultAddressId)
  ) return null;
  if (
    typeof input.defaultPointerRevision !== 'number'
    || !Number.isSafeInteger(input.defaultPointerRevision)
    || input.defaultPointerRevision < 0
  ) return null;
  return {
    _id: input._id,
    accountId: input.accountId,
    defaultAddressId: input.defaultAddressId,
    defaultPointerRevision: input.defaultPointerRevision,
    writeFenceId: input.writeFenceId,
  };
}

/** Narrows the committed replay record shape; it does not prove transaction completion. */
export function parsePrivateAddressBookIdempotencyDocument(
  input: unknown,
): PrivateAddressBookIdempotencyDocument | null {
  if (!isRecord(input) || !hasExactKeys(input, IDEMPOTENCY_FIELDS)) return null;
  if (!isNonblankString(input._id) || typeof input.payloadDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.payloadDigest)) {
    return null;
  }
  const originalResult = parsePrivateAddressBookOriginalResult(input.originalResult);
  if (originalResult === null) return null;
  return {
    _id: input._id,
    payloadDigest: input.payloadDigest,
    originalResult,
  };
}

function parsePrivateAddressBookOriginalResult(
  input: unknown,
): PrivateAddressBookIdempotencyDocument['originalResult'] | null {
  const parsed = parseCommandResult(input);
  if (!parsed.ok) return null;
  if (parsed.value.status === 'succeeded') {
    const value = parseMutationSuccessValue(parsed.value.value);
    return value === null
      ? null
      : { status: 'succeeded', requestId: parsed.value.requestId, value };
  }
  if (parsed.value.status === 'rejected') {
    const { category, code, requestId } = parsed.value.error;
    if (!isKnownRejectedError(category, code)) return null;
    return { status: 'rejected', requestId: parsed.value.requestId, error: { category, code, requestId } };
  }
  if (parsed.value.status === 'failed') {
    const { category, code, requestId } = parsed.value.error;
    if (category !== 'internal-failure' || code !== 'INVALID_MUTATION_STATE') return null;
    return { status: 'failed', requestId: parsed.value.requestId, error: { category, code, requestId } };
  }
  if (parsed.value.status === 'processing' || parsed.value.status === 'unknown') {
    return { status: parsed.value.status, requestId: parsed.value.requestId };
  }
  return null;
}

function parseMutationSuccessValue(input: unknown): PrivateAddressBookMutationSuccessValue | null {
  if (!isRecord(input)) return null;
  if (Object.prototype.hasOwnProperty.call(input, 'deletedAddressId')) {
    if (
      !hasExactKeys(input, ['deletedAddressId', 'defaultPointerId', 'defaultPointerRevision'])
      || !isPrivateAddressBookAddressId(input.deletedAddressId)
      || !isOptionalAddressId(input.defaultPointerId)
      || !isRevision(input.defaultPointerRevision)
    ) return null;
    return {
      deletedAddressId: input.deletedAddressId,
      defaultPointerId: input.defaultPointerId,
      defaultPointerRevision: input.defaultPointerRevision,
    };
  }
  if (
    !hasExactKeys(input, ['addressId', 'version', 'defaultPointerId', 'defaultPointerRevision'])
    || !isPrivateAddressBookAddressId(input.addressId)
    || !isRevision(input.version)
    || input.version < 1
    || !isOptionalAddressId(input.defaultPointerId)
    || !isRevision(input.defaultPointerRevision)
  ) return null;
  return {
    addressId: input.addressId,
    version: input.version,
    defaultPointerId: input.defaultPointerId,
    defaultPointerRevision: input.defaultPointerRevision,
  };
}

function isKnownRejectedError(category: string, code: string): boolean {
  return (category === 'version-conflict'
      && (code === 'ADDRESS_VERSION_CONFLICT' || code === 'DEFAULT_POINTER_REVISION_CONFLICT'))
    || (category === 'business-rejected'
      && (code === 'ADDRESS_NOT_FOUND'
        || code === 'ADDRESS_VERSION_EXHAUSTED'
        || code === 'DEFAULT_POINTER_REVISION_EXHAUSTED'));
}

function readDraftFields(record: Record<string, unknown>): unknown {
  return {
    contact: record.contact,
    phone: record.phone,
    community: record.community,
    detailAddress: record.detailAddress,
    remark: record.remark,
  };
}

function matchesDraft(record: Record<string, unknown>, draft: PrivateAddressBookEntryDraft): boolean {
  return record.contact === draft.contact
    && record.phone === draft.phone
    && record.community === draft.community
    && record.detailAddress === draft.detailAddress
    && record.remark === draft.remark;
}

function hasExactKeys(record: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(record);
  return actual.length === expected.length && actual.every((key) => expected.includes(key));
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}

function isOptionalAddressId(input: unknown): input is string | null {
  return input === null || isPrivateAddressBookAddressId(input);
}

function isRevision(input: unknown): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= 0;
}
