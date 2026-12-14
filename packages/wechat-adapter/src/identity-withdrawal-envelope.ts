/// <reference path="./node-forge.d.ts" />
import forge from 'node-forge/lib/forge.js';
import 'node-forge/lib/pem.js';
import 'node-forge/lib/rsa.js';
import 'node-forge/lib/aes.js';
import { identityWithdrawalProtocol, identityWithdrawalRequestContext, identityWithdrawalResponseContext,
  isIdentityWithdrawalBox, type IdentityWithdrawalEnvelope, type IdentityWithdrawalTransport,
} from '@xianglin/shared';
import { createWechatFunctionTransport, type WechatCloudInvoker } from './function-transport';

export interface WechatSecureRandom {
  getRandomValues(options: { length: number }): PromiseLike<{ randomValues: ArrayBuffer }>;
}

export function createWechatIdentityWithdrawalTransport(
  cloud: WechatCloudInvoker<IdentityWithdrawalEnvelope>, functionName: string, environmentId: string,
  publicModulus: string, platform: WechatSecureRandom,
): IdentityWithdrawalTransport {
  if (!/^[89a-f](?:[a-f0-9]{511}|[a-f0-9]{767})$/.test(publicModulus)) {
    throw new Error('SP09_INVALID_ENVELOPE_PUBLIC_KEY');
  }
  const publicKey = forge.pki.setRsaPublicKey(new forge.jsbn.BigInteger(publicModulus, 16), new forge.jsbn.BigInteger('10001', 16));
  const transport = createWechatFunctionTransport(cloud, functionName, environmentId);

  return {
    async invoke(event) {
      const { randomValues } = await platform.getRandomValues({ length: 108 });
      if (randomValues.byteLength !== 108) throw new Error('SP09_INVALID_RANDOM_BYTES');
      const entropy = String.fromCharCode(...new Uint8Array(randomValues));
      const keys = entropy.slice(0, 64);
      const iv = entropy.slice(96);
      const wrappedKeys = publicKey.encrypt(keys, 'RSA-OAEP', {
        md: forge.md.sha256.create(), mgf1: { md: forge.md.sha256.create() }, seed: entropy.slice(64, 96),
        label: identityWithdrawalProtocol,
      });
      const cipher = forge.cipher.createCipher('AES-GCM', keys.slice(0, 32));
      cipher.start({ iv, additionalData: identityWithdrawalRequestContext, tagLength: 128 });
      cipher.update(forge.util.createBuffer(JSON.stringify(event), 'utf8'));
      if (!cipher.finish()) throw new Error('SP09_REQUEST_ENCRYPTION_FAILED');
      const reply = await transport.invoke({ protocol: identityWithdrawalProtocol, wrappedKeys: forge.util.bytesToHex(wrappedKeys),
        iv: forge.util.bytesToHex(iv), ciphertext: cipher.output.toHex(), tag: cipher.mode.tag.toHex() });
      if (!isIdentityWithdrawalBox(reply)) throw new Error('SP09_INVALID_ENCRYPTED_RESPONSE');

      const decipher = forge.cipher.createDecipher('AES-GCM', keys.slice(32));
      decipher.start({ iv: forge.util.hexToBytes(reply.iv), additionalData: identityWithdrawalResponseContext,
        tagLength: 128, tag: forge.util.createBuffer(forge.util.hexToBytes(reply.tag)) });
      decipher.update(forge.util.createBuffer(forge.util.hexToBytes(reply.ciphertext)));
      if (!decipher.finish()) throw new Error('SP09_RESPONSE_AUTHENTICATION_FAILED');
      const result: unknown = JSON.parse(forge.util.decodeUtf8(decipher.output.getBytes()));
      return result;
    },
  };
}
