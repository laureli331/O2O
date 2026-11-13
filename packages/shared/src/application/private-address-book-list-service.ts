import {
  isPrivateAddressBookEntryAfterCursor,
  parsePrivateAddressBookListCursor,
  type PrivateAddressBookListCursor,
  type PrivateAddressBookListEntry,
  type PrivateAddressBookListQuery,
} from '../contracts/private-address-book-list';
import { comparePrivateAddressBookListEntriesDescending } from '../contracts/private-address-book-list';
import { isPrivateAddressBookAddressId } from '../contracts/private-address-book';

export interface PrivateAddressBookListServiceInput {
  readonly trustedOwnerScope: string;
  readonly cursor: unknown | null;
  readonly pageSize: number;
}

export interface PrivateAddressBookDefaultPointer {
  readonly defaultAddressId: string | null;
  readonly revision: number;
}

export interface PrivateAddressBookListServicePorts<TEntry extends PrivateAddressBookListEntry> {
  /** Maximum page size supported by the injected storage port. */
  readonly maxPageSize: number;
  readonly resolveAccountId: (trustedOwnerScope: string) => string;
  readonly readOwnerDefaultPointer: (accountId: string) => Promise<PrivateAddressBookDefaultPointer>;
  readonly readOwnerAddress: (accountId: string, addressId: string) => Promise<TEntry | null>;
  readonly queryOwnerAddressPage: (query: PrivateAddressBookListQuery) => Promise<readonly TEntry[]>;
}

export type PrivateAddressBookListServiceResult<TEntry extends PrivateAddressBookListEntry> =
  | {
    readonly kind: 'listed';
    readonly pinnedDefault: TEntry | null;
    readonly entries: readonly TEntry[];
    readonly nextCursor: PrivateAddressBookListCursor | null;
  }
  | { readonly kind: 'invalid-context' | 'invalid-cursor' | 'stale-cursor' | 'invalid-state' };

/**
 * SDK-neutral list orchestration. Ports must enforce owner-scoped storage reads;
 * this service validates the returned shape/order but cannot prove the query implementation.
 */
export async function listPrivateAddressBookEntries<TEntry extends PrivateAddressBookListEntry>(
  input: PrivateAddressBookListServiceInput,
  ports: PrivateAddressBookListServicePorts<TEntry>,
): Promise<PrivateAddressBookListServiceResult<TEntry>> {
  if (typeof input.trustedOwnerScope !== 'string' || input.trustedOwnerScope.trim().length === 0) {
    return { kind: 'invalid-context' };
  }
  const accountId = ports.resolveAccountId(input.trustedOwnerScope);
  if (!isNonblankString(accountId)) return { kind: 'invalid-context' };
  if (!Number.isSafeInteger(ports.maxPageSize) || ports.maxPageSize < 1) return { kind: 'invalid-state' };
  if (!Number.isSafeInteger(input.pageSize) || input.pageSize < 1
    || input.pageSize > ports.maxPageSize || input.pageSize >= Number.MAX_SAFE_INTEGER) {
    return { kind: 'invalid-cursor' };
  }

  let cursor: PrivateAddressBookListCursor | null = null;
  if (input.cursor !== null) {
    const parsedCursor = parsePrivateAddressBookListCursor(input.cursor);
    if (!parsedCursor.ok) return { kind: 'invalid-cursor' };
    cursor = parsedCursor.value;
  }

  const pointer: unknown = await ports.readOwnerDefaultPointer(accountId);
  if (!isValidPointer(pointer)) return { kind: 'invalid-state' };
  if (cursor !== null && cursor.defaultPointerRevision !== pointer.revision) {
    return { kind: 'stale-cursor' };
  }

  let pinnedDefault: TEntry | null = null;
  if (cursor === null && pointer.defaultAddressId !== null) {
    pinnedDefault = await ports.readOwnerAddress(accountId, pointer.defaultAddressId);
    if (!isValidEntry(pinnedDefault) || pinnedDefault.addressId !== pointer.defaultAddressId) {
      return { kind: 'invalid-state' };
    }
  }

  const queried = await ports.queryOwnerAddressPage({
    accountId,
    excludeAddressId: pointer.defaultAddressId,
    after: cursor === null ? null : { createdAt: cursor.createdAt, addressId: cursor.addressId },
    limit: input.pageSize + 1,
  });
  if (!Array.isArray(queried) || queried.length > input.pageSize + 1) return { kind: 'invalid-state' };

  // Bracket the page read with the owner pointer revision. If it changed while
  // the page was being read, the caller must refresh instead of receiving a
  // page that may disagree with the pinned default entry.
  const verifiedPointer: unknown = await ports.readOwnerDefaultPointer(accountId);
  if (!isValidPointer(verifiedPointer)) return { kind: 'invalid-state' };
  if (verifiedPointer.revision !== pointer.revision) return { kind: 'stale-cursor' };
  if (verifiedPointer.defaultAddressId !== pointer.defaultAddressId) return { kind: 'invalid-state' };

  const seen = new Set<string>();
  for (let index = 0; index < queried.length; index += 1) {
    const entry = queried[index];
    if (!isValidEntry(entry) || entry.addressId === pointer.defaultAddressId || seen.has(entry.addressId)) {
      return { kind: 'invalid-state' };
    }
    if (cursor !== null && !isPrivateAddressBookEntryAfterCursor(entry, cursor)) {
      return { kind: 'invalid-state' };
    }
    if (index > 0 && comparePrivateAddressBookListEntriesDescending(queried[index - 1], entry) >= 0) {
      return { kind: 'invalid-state' };
    }
    seen.add(entry.addressId);
  }

  const entries = queried.slice(0, input.pageSize);
  const hasMore = queried.length > input.pageSize;
  const last = entries.at(-1);
  return {
    kind: 'listed',
    pinnedDefault,
    entries,
    nextCursor: hasMore && last !== undefined
      ? { createdAt: last.createdAt, addressId: last.addressId, defaultPointerRevision: pointer.revision }
      : null,
  };
}

function isValidPointer(input: unknown): input is PrivateAddressBookDefaultPointer {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const record = input as Record<string, unknown>;
  return (record.defaultAddressId === null || isPrivateAddressBookAddressId(record.defaultAddressId))
    && typeof record.revision === 'number'
    && Number.isSafeInteger(record.revision)
    && record.revision >= 0;
}

function isValidEntry(input: unknown): input is PrivateAddressBookListEntry {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const record = input as Record<string, unknown>;
  return isPrivateAddressBookAddressId(record.addressId)
    && typeof record.createdAt === 'number'
    && Number.isSafeInteger(record.createdAt)
    && record.createdAt >= 0;
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
