import { createHash } from 'node:crypto';

const OWNER_CONTROL_ID_PREFIX = 'owner_v1_';
const OWNER_CONTROL_ID_DOMAIN = 'F09\0owner-control\0';

/** Derives a fixed ASCII owner-control document ID from the exact stable account ID. */
export function createPrivateAddressBookOwnerControlDocumentId(accountId: string): string {
  if (typeof accountId !== 'string' || accountId.trim().length === 0) {
    throw new Error('INVALID_F09_ACCOUNT_ID');
  }

  const digest = createHash('sha256')
    .update(`${OWNER_CONTROL_ID_DOMAIN}${accountId}`, 'utf8')
    .digest('hex');
  return `${OWNER_CONTROL_ID_PREFIX}${digest}`;
}
