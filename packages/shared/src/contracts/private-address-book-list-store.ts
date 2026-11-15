import type { PrivateAddressBookListEntry, PrivateAddressBookListQuery } from './private-address-book-list';
import type { PrivateAddressBookPhysicalCollection } from './private-address-book-record-store';

export type PrivateAddressBookPhysicalListEntry = PrivateAddressBookListEntry & Readonly<{
  contact: string;
  phone: string;
  community: string;
  detailAddress: string;
  remark: string;
}>;

/** Injected, SDK-neutral reads for the local F09 physical address-list adapter. */
export interface PrivateAddressBookListPhysicalStore {
  /** Storage limit advertised to shared pagination; one extra row is requested for lookahead. */
  readonly maxPageSize: number;
  readonly resolveAccountId: (trustedOwnerScope: string) => string;
  /** Optional deterministic test override; the Node adapter supplies the accepted local candidate by default. */
  readonly deriveOwnerControlDocumentId?: (accountId: string) => string;
  readonly getDocument: (
    collection: PrivateAddressBookPhysicalCollection,
    documentId: string,
  ) => Promise<unknown | null>;
  /** Must query only this account, apply exclusion and keyset boundary, then return the requested order. */
  readonly queryOwnerAddressPage: (query: PrivateAddressBookListQuery) => Promise<readonly unknown[]>;
}
