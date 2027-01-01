import type { ErrandPublicationEvent, ErrandPublicationTransport } from '@xianglin/shared';
import { createWechatFunctionTransport } from './function-transport';

/** The caller supplies the initialized wx.cloud instance for the intended environment. */
export function createWechatErrandPublicationTransport(
  cloud: { callFunction(options: { name: string; data: ErrandPublicationEvent; config?: { env: string } }): PromiseLike<unknown> },
  functionName: string,
  environmentId?: string,
): ErrandPublicationTransport {
  return createWechatFunctionTransport<ErrandPublicationEvent>(cloud, functionName, environmentId);
}

export async function createWechatRequestId(platform: {
  getRandomValues(options: { length: number }): PromiseLike<{ randomValues: ArrayBuffer }>;
}, prefix: string): Promise<string> {
  const { randomValues } = await platform.getRandomValues({ length: 16 });
  if (randomValues.byteLength !== 16) throw new Error('ERRAND_PUBLICATION_INVALID_RANDOM_BYTES');
  return `${prefix}_${Array.from(new Uint8Array(randomValues), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function createWechatPublicationId(platform: Parameters<typeof createWechatRequestId>[0]) {
  return createWechatRequestId(platform, 'errand');
}
