import type { ErrandPublicationEvent, ErrandPublicationTransport } from '@xianglin/shared';

/** The caller supplies the initialized wx.cloud instance for the intended environment. */
export function createWechatErrandPublicationTransport(
  cloud: { callFunction(options: { name: string; data: ErrandPublicationEvent }): PromiseLike<unknown> },
  functionName: string,
): ErrandPublicationTransport {
  if (functionName.length === 0 || functionName.trim() !== functionName) {
    throw new Error('ERRAND_PUBLICATION_INVALID_FUNCTION_NAME');
  }

  return {
    async invoke(event) {
      const response = await cloud.callFunction({ name: functionName, data: event });
      if (typeof response !== 'object' || response === null || Array.isArray(response)
        || !Object.hasOwn(response, 'result') || !('result' in response)) {
        throw new Error('ERRAND_PUBLICATION_INVALID_WECHAT_RESPONSE');
      }
      return response.result;
    },
  };
}
