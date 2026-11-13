import type { Db } from '@cloudbase/database';
import type { PrivateAddressBookListQuery } from '../../../../packages/shared/src/contracts/private-address-book-list';
import type { PrivateAddressBookListPhysicalStore } from '../../../../packages/shared/src/contracts/private-address-book-list-store';
import { isPrivateAddressBookAddressId } from '../../../../packages/shared/src/contracts/private-address-book';

const ADDRESS_COLLECTION = 'f09_address_entries' as const;
const MAX_CLOUDBASE_QUERY_LIMIT = 1000;

/** One row is reserved by shared pagination to detect whether another page exists. */
export const CLOUDBASE_PRIVATE_ADDRESS_BOOK_MAX_PAGE_SIZE = MAX_CLOUDBASE_QUERY_LIMIT - 1;

type AddressListQueryPort = PrivateAddressBookListPhysicalStore['queryOwnerAddressPage'];

/**
 * Builds the F09 owner-scoped keyset query with the pinned CloudBase Node SDK.
 * This adapter does not authenticate the owner or prove server-side query/index behavior.
 */
export function createCloudBasePrivateAddressBookListQueryPort(
  database: Pick<Db, 'collection' | 'command'>,
): AddressListQueryPort {
  return async (query: PrivateAddressBookListQuery) => {
    assertValidQuery(query);

    const command = database.command;
    const base = { accountId: query.accountId };
    let condition: object;

    if (query.after === null) {
      condition = query.excludeAddressId === null
        ? base
        : { ...base, _id: command.neq(query.excludeAddressId) };
    } else {
      const earlierTimestamp = query.excludeAddressId === null
        ? { ...base, createdAt: command.lt(query.after.createdAt) }
        : {
          ...base,
          _id: command.neq(query.excludeAddressId),
          createdAt: command.lt(query.after.createdAt),
        };
      const sameTimestampEarlierId = {
        ...base,
        createdAt: query.after.createdAt,
        _id: query.excludeAddressId === null
          ? command.lt(query.after.addressId)
          : command.neq(query.excludeAddressId).and(command.lt(query.after.addressId)),
      };
      condition = command.or(earlierTimestamp, sameTimestampEarlierId);
    }

    const result: unknown = await database.collection(ADDRESS_COLLECTION)
      .where(condition)
      .orderBy('createdAt', 'desc')
      .orderBy('_id', 'desc')
      .limit(query.limit)
      .get();
    const rows = readRows(result);
    if (rows.length > query.limit) throw new Error('INVALID_F09_ADDRESS_LIST_QUERY_RESULT');
    return rows;
  };
}

function assertValidQuery(query: PrivateAddressBookListQuery): void {
  if (typeof query.accountId !== 'string' || query.accountId.trim().length === 0) {
    throw new Error('INVALID_F09_ADDRESS_LIST_QUERY');
  }
  if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > MAX_CLOUDBASE_QUERY_LIMIT) {
    throw new Error('INVALID_F09_ADDRESS_LIST_QUERY');
  }
  if (query.excludeAddressId !== null && !isPrivateAddressBookAddressId(query.excludeAddressId)) {
    throw new Error('INVALID_F09_ADDRESS_LIST_QUERY');
  }
  if (query.after !== null && (
    !Number.isSafeInteger(query.after.createdAt)
    || query.after.createdAt < 0
    || !isPrivateAddressBookAddressId(query.after.addressId)
  )) {
    throw new Error('INVALID_F09_ADDRESS_LIST_QUERY');
  }
}

function readRows(input: unknown): readonly unknown[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('INVALID_F09_ADDRESS_LIST_QUERY_RESULT');
  }
  const data: unknown = (input as Record<string, unknown>).data;
  if (!Array.isArray(data)) throw new Error('INVALID_F09_ADDRESS_LIST_QUERY_RESULT');
  return data;
}
