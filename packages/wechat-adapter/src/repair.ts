import { openRepairRuntime, type RepairRuntimePorts } from '@xianglin/shared';
import { createWechatFunctionTransport, type WechatCloudInvoker } from './function-transport';
import { createWechatRequestId } from './index';

type RepairEvent = Parameters<RepairRuntimePorts['invoke']>[0];
interface WechatRepairPlatform {
  readonly cloud: WechatCloudInvoker<RepairEvent> & { init(options: { env: string }): unknown };
  readonly getAccountInfoSync: () => { miniProgram: { appId: string } };
  readonly getRandomValues: Parameters<typeof createWechatRequestId>[0]['getRandomValues'];
  readonly getStorageInfoSync: () => { keys: string[] };
  readonly getStorageSync: (key: string) => unknown;
  readonly setStorageSync: (key: string, value: unknown) => void;
  readonly removeStorageSync: (key: string) => void;
}

export async function openWechatRepairRuntime(platform: WechatRepairPlatform, config: {
  readonly appId: string;
  readonly environmentId: string;
  readonly functionName: string;
}) {
  const { appId, environmentId, functionName } = config;
  if (!appId || platform.getAccountInfoSync().miniProgram.appId !== appId
    || !environmentId || environmentId.trim() !== environmentId || !functionName || functionName.trim() !== functionName) {
    throw Error('REPAIR_INVALID_CONFIGURATION');
  }
  await platform.cloud.init({ env: environmentId });
  const transport = createWechatFunctionTransport<RepairEvent>(platform.cloud, functionName, environmentId);
  return openRepairRuntime({
    namespace: JSON.stringify([appId, environmentId, functionName]),
    createRequestId: () => createWechatRequestId(platform, 'repair'),
    invoke: transport.invoke,
    storage: {
      read(key) {
        const { keys } = platform.getStorageInfoSync();
        if (!Array.isArray(keys)) throw Error('REPAIR_STORAGE_UNAVAILABLE');
        if (!keys.includes(key)) return null;
        const value = platform.getStorageSync(key);
        if (value == null) throw Error('REPAIR_STORAGE_UNAVAILABLE');
        return value;
      },
      save: (key, value) => platform.setStorageSync(key, value),
      clear: key => platform.removeStorageSync(key),
    },
  });
}
