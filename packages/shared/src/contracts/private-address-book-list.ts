import { isPrivateAddressBookAddressId } from './private-address-book';

/** Stable keyset boundary for the F09 non-default address list. */
export interface PrivateAddressBookListCursor {
  readonly createdAt: number;
  readonly addressId: string;
  readonly defaultPointerRevision: number;
}

export interface PrivateAddressBookListEntry {
  readonly createdAt: number;
  readonly addressId: string;
  readonly [field: string]: unknown;
}

/** Query boundary passed from shared list orchestration to an injected storage port. */
export interface PrivateAddressBookListQuery {
  readonly accountId: string;
  readonly excludeAddressId: string | null;
  readonly after: Pick<PrivateAddressBookListCursor, 'createdAt' | 'addressId'> | null;
  readonly limit: number;
}

export type ParsePrivateAddressBookListCursorResult =
  | { readonly ok: true; readonly value: PrivateAddressBookListCursor }
  | {
    readonly ok: false;
    readonly reason:
      | 'not-object'
      | 'missing-field'
      | 'invalid-created-at'
      | 'invalid-address-id'
      | 'invalid-default-pointer-revision'
      | 'unexpected-field';
  };

/**
 * Parses an untrusted cursor shape only. A cursor is pagination state, never an
 * owner identity or authorization token.
 */
export function parsePrivateAddressBookListCursor(input: unknown): ParsePrivateAddressBookListCursorResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reason: 'not-object' };
  }
  const record = input as Record<string, unknown>;
  const expectedFields = ['createdAt', 'addressId', 'defaultPointerRevision'];
  if (expectedFields.some((field) => !Object.prototype.hasOwnProperty.call(record, field))) {
    return { ok: false, reason: 'missing-field' };
  }
  const unexpectedField = Object.keys(record).find((field) => !expectedFields.includes(field));
  if (unexpectedField !== undefined) return { ok: false, reason: 'unexpected-field' };
  if (typeof record.createdAt !== 'number' || !Number.isSafeInteger(record.createdAt) || record.createdAt < 0) {
    return { ok: false, reason: 'invalid-created-at' };
  }
  if (!isPrivateAddressBookAddressId(record.addressId)) {
    return { ok: false, reason: 'invalid-address-id' };
  }
  if (typeof record.defaultPointerRevision !== 'number'
    || !Number.isSafeInteger(record.defaultPointerRevision)
    || record.defaultPointerRevision < 0) {
    return { ok: false, reason: 'invalid-default-pointer-revision' };
  }
  return {
    ok: true,
    value: {
      createdAt: record.createdAt,
      addressId: record.addressId,
      defaultPointerRevision: record.defaultPointerRevision,
    },
  };
}

/**
 * Orders rows by server-created epoch milliseconds and opaque address ID,
 * both descending. The ID tie-breaker keeps equal-millisecond pages stable.
 */
export function comparePrivateAddressBookListEntriesDescending(
  left: PrivateAddressBookListEntry,
  right: PrivateAddressBookListEntry,
): number {
  if (left.createdAt !== right.createdAt) return left.createdAt > right.createdAt ? -1 : 1;
  if (left.addressId === right.addressId) return 0;
  return left.addressId > right.addressId ? -1 : 1;
}

/** Returns whether a row belongs strictly after a descending keyset cursor. */
export function isPrivateAddressBookEntryAfterCursor(
  entry: PrivateAddressBookListEntry,
  cursor: Pick<PrivateAddressBookListCursor, 'createdAt' | 'addressId'>,
): boolean {
  return entry.createdAt < cursor.createdAt
    || (entry.createdAt === cursor.createdAt && entry.addressId < cursor.addressId);
}

/**
 * Applies the confirmed presentation order to a supplied owner-scoped set.
 * This pure helper does not fetch pages or prove that a query was owner-scoped.
 */
export function orderPrivateAddressBookListEntries<TEntry extends PrivateAddressBookListEntry>(
  entries: readonly TEntry[],
  defaultAddressId: string | null,
): { readonly pinnedDefault: TEntry | null; readonly entries: readonly TEntry[] } {
  const sorted = [...entries].sort(comparePrivateAddressBookListEntriesDescending);
  const pinnedDefault = defaultAddressId === null
    ? null
    : sorted.find((entry) => entry.addressId === defaultAddressId) ?? null;
  return {
    pinnedDefault,
    entries: sorted.filter((entry) => entry.addressId !== defaultAddressId),
  };
}
