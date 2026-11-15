import { randomUUID } from 'node:crypto';
import { isPrivateAddressBookAddressId } from '../../../../packages/shared/src/contracts/private-address-book';

/** Generates a cryptographically random UUID v4 that satisfies the F09 ASCII address-ID contract. */
export function createPrivateAddressBookAddressId(): string {
  const addressId = randomUUID();
  if (!isPrivateAddressBookAddressId(addressId)) {
    throw new Error('INVALID_GENERATED_F09_ADDRESS_ID');
  }
  return addressId;
}

/** Generates an opaque per-command fence token before a transaction can be re-entered. */
export function createPrivateAddressBookWriteFenceId(): string {
  return randomUUID();
}
