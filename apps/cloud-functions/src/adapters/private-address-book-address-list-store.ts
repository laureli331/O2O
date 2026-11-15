import { listPrivateAddressBookEntries } from '../../../../packages/shared/src/application/private-address-book-list-service';
import type { PrivateAddressBookListServiceInput } from '../../../../packages/shared/src/application/private-address-book-list-service';
import type {
  PrivateAddressBookListPhysicalStore,
  PrivateAddressBookPhysicalListEntry,
} from '../../../../packages/shared/src/contracts/private-address-book-list-store';
import {
  parsePrivateAddressBookAddressDocument,
  parsePrivateAddressBookOwnerControlDocument,
} from './private-address-book-documents';
import { createPrivateAddressBookOwnerControlDocumentId } from './private-address-book-owner-control-id';

const ADDRESS_COLLECTION = 'f09_address_entries' as const;
const OWNER_CONTROL_COLLECTION = 'f09_owner_controls' as const;

/**
 * SDK-neutral physical mapping for local list reads. It does not authenticate,
 * select a database API, or establish CloudBase query/index behavior.
 */
export async function listPrivateAddressBookWithPhysicalStore(
  input: PrivateAddressBookListServiceInput,
  dependencies: PrivateAddressBookListPhysicalStore,
) {
  try {
    return await listPrivateAddressBookEntries(input, {
      maxPageSize: dependencies.maxPageSize,
      resolveAccountId: dependencies.resolveAccountId,
      readOwnerDefaultPointer: async (accountId) => {
        const ownerControlId = (dependencies.deriveOwnerControlDocumentId
          ?? createPrivateAddressBookOwnerControlDocumentId)(accountId);
        if (!isNonblankString(ownerControlId)) throw new InvalidPhysicalListState();
        const stored = await dependencies.getDocument(OWNER_CONTROL_COLLECTION, ownerControlId);
        if (stored === null) return { defaultAddressId: null, revision: 0 };
        const control = parsePrivateAddressBookOwnerControlDocument(stored);
        if (control === null || control._id !== ownerControlId || control.accountId !== accountId) {
          throw new InvalidPhysicalListState();
        }
        return {
          defaultAddressId: control.defaultAddressId,
          revision: control.defaultPointerRevision,
        };
      },
      readOwnerAddress: async (accountId, addressId) => {
        const stored = await dependencies.getDocument(ADDRESS_COLLECTION, addressId);
        if (stored === null) return null;
        return parseOwnedAddress(stored, addressId, accountId);
      },
      queryOwnerAddressPage: async (query) => {
        const rows = await dependencies.queryOwnerAddressPage(query);
        if (!Array.isArray(rows)) throw new InvalidPhysicalListState();
        return rows.map((row) => parseOwnedAddress(row, null, query.accountId));
      },
    });
  } catch (error) {
    if (error instanceof InvalidPhysicalListState) return { kind: 'invalid-state' } as const;
    throw error;
  }
}

function parseOwnedAddress(
  input: unknown,
  expectedAddressId: string | null,
  accountId: string,
): PrivateAddressBookPhysicalListEntry {
  const address = parsePrivateAddressBookAddressDocument(input);
  if (address === null || (expectedAddressId !== null && address._id !== expectedAddressId)
    || address.accountId !== accountId) {
    throw new InvalidPhysicalListState();
  }
  return {
    addressId: address._id,
    createdAt: address.createdAt,
    contact: address.contact,
    phone: address.phone,
    community: address.community,
    detailAddress: address.detailAddress,
    remark: address.remark,
  };
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}

class InvalidPhysicalListState extends Error {
  constructor() {
    super('INVALID_F09_ADDRESS_LIST_STATE');
    this.name = 'InvalidPhysicalListState';
  }
}
