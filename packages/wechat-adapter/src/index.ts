import type { ErrandPublicationEvent, ErrandPublicationTransport } from '@xianglin/shared';

/** The caller supplies the initialized wx.cloud instance for the intended environment. */
export function createWechatErrandPublicationTransport(
  cloud: { callFunction(options: { name: string; data: ErrandPublicationEvent; config?: { env: string } }): PromiseLike<unknown> },
  functionName: string,
  environmentId?: string,
): ErrandPublicationTransport {
  if (functionName.length === 0 || functionName.trim() !== functionName) {
    throw new Error('ERRAND_PUBLICATION_INVALID_FUNCTION_NAME');
  }

  return {
    async invoke(event) {
      const response = await cloud.callFunction({ name: functionName, data: event, ...(environmentId ? { config: { env: environmentId } } : {}) });
      if (typeof response !== 'object' || response === null || Array.isArray(response)
        || !Object.hasOwn(response, 'result') || !('result' in response)) {
        throw new Error('ERRAND_PUBLICATION_INVALID_WECHAT_RESPONSE');
      }
      return response.result;
    },
  };
}

export async function createWechatPublicationId(platform: {
  getRandomValues(options: { length: number }): PromiseLike<{ randomValues: ArrayBuffer }>;
}): Promise<string> {
  const { randomValues } = await platform.getRandomValues({ length: 16 });
  if (randomValues.byteLength !== 16) throw new Error('ERRAND_PUBLICATION_INVALID_RANDOM_BYTES');
  return `errand_${Array.from(new Uint8Array(randomValues), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
