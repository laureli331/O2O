export const identityWithdrawalProtocol = 'xianglin.sp09.v1';
export const identityWithdrawalRequestContext = `${identityWithdrawalProtocol}/request`;
export const identityWithdrawalResponseContext = `${identityWithdrawalProtocol}/response`;

export interface IdentityWithdrawalBox {
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
}

export interface IdentityWithdrawalEnvelope extends IdentityWithdrawalBox {
  readonly protocol: typeof identityWithdrawalProtocol;
  readonly wrappedKeys: string;
}

export function isIdentityWithdrawalBox(value: unknown): value is IdentityWithdrawalBox {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return 'iv' in value && 'tag' in value && 'ciphertext' in value
    && typeof value.iv === 'string' && /^[a-f0-9]{24}$/.test(value.iv)
    && typeof value.tag === 'string' && /^[a-f0-9]{32}$/.test(value.tag)
    && typeof value.ciphertext === 'string' && value.ciphertext.length <= 1024
    && /^(?:[a-f0-9]{2})+$/.test(value.ciphertext);
}
