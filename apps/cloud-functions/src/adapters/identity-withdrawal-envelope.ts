import { createCipheriv, createDecipheriv, createPrivateKey, privateDecrypt, randomBytes } from 'node:crypto';
import { identityWithdrawalProtocol, identityWithdrawalRequestContext, identityWithdrawalResponseContext,
  isIdentityWithdrawalBox,
} from '../../../../packages/shared/src/contracts/identity-withdrawal-envelope';

export function protectIdentityWithdrawal(privateKeyPem: string, handle: (event: unknown) => Promise<unknown>) {
  const privateKey = createPrivateKey(privateKeyPem);
  const details = privateKey.asymmetricKeyDetails;
  if (privateKey.asymmetricKeyType !== 'rsa' || details?.publicExponent !== 65537n
    || (details.modulusLength !== 2048 && details.modulusLength !== 3072)) {
    throw new Error('SP09_INVALID_ENVELOPE_KEY');
  }
  const wrappedLength = details.modulusLength / 4;

  return async (input: unknown) => {
    if (!isIdentityWithdrawalBox(input) || !('protocol' in input) || input.protocol !== identityWithdrawalProtocol
      || !('wrappedKeys' in input) || typeof input.wrappedKeys !== 'string'
      || input.wrappedKeys.length !== wrappedLength || !/^[a-f0-9]+$/.test(input.wrappedKeys)) return null;

    try {
      const keys = privateDecrypt({ key: privateKey, oaepHash: 'sha256', oaepLabel: Buffer.from(identityWithdrawalProtocol) },
        Buffer.from(input.wrappedKeys, 'hex'));
      if (keys.length !== 64) return null;

      const decipher = createDecipheriv('aes-256-gcm', keys.subarray(0, 32), Buffer.from(input.iv, 'hex'));
      decipher.setAAD(Buffer.from(identityWithdrawalRequestContext));
      decipher.setAuthTag(Buffer.from(input.tag, 'hex'));
      const request: unknown = JSON.parse(Buffer.concat([decipher.update(input.ciphertext, 'hex'), decipher.final()]).toString('utf8'));
      const result = await handle(request);

      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', keys.subarray(32), iv);
      cipher.setAAD(Buffer.from(identityWithdrawalResponseContext));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(result), 'utf8'), cipher.final()]);
      return { iv: iv.toString('hex'), ciphertext: ciphertext.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
    } catch {
      return null;
    }
  };
}
