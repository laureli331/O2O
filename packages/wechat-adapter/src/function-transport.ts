export interface WechatCloudInvoker<T> {
  callFunction(options: { name: string; data: T; config?: { env: string } }): PromiseLike<unknown>;
}

export function createWechatFunctionTransport<T>(cloud: WechatCloudInvoker<T>, functionName: string, environmentId?: string) {
  if (functionName.length === 0 || functionName.trim() !== functionName) {
    throw new Error('ERRAND_PUBLICATION_INVALID_FUNCTION_NAME');
  }

  return {
    async invoke(event: T) {
      const response = await cloud.callFunction({ name: functionName, data: event, ...(environmentId ? { config: { env: environmentId } } : {}) });
      if (typeof response !== 'object' || response === null || Array.isArray(response)
        || !Object.hasOwn(response, 'result') || !('result' in response)) {
        throw new Error('ERRAND_PUBLICATION_INVALID_WECHAT_RESPONSE');
      }
      return response.result;
    },
  };
}
