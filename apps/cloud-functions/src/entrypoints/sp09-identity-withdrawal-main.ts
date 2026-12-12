import { createCloudBaseIdentityWithdrawal, sp09IdentityCollections,
  type CloudBaseIdentityDatabase, type CloudBaseIdentityTransaction,
} from '../adapters/identity-withdrawal-cloudbase';
import { createIdentityWithdrawalEvent } from './identity-withdrawal-event';

export function createSp09IdentityWithdrawalMain<T extends CloudBaseIdentityTransaction>(
  database: CloudBaseIdentityDatabase<T>, config: {
    readonly expectedWechatAppId: string;
    readonly signingKey: string;
    readonly getWXContext: () => unknown;
    readonly clock?: () => number;
  },
) {
  if (!/^wx[0-9a-f]{16}$/.test(config.expectedWechatAppId)) throw new Error('SP09_INVALID_WECHAT_APP_ID');
  return async (event: unknown) => {
    const store = createCloudBaseIdentityWithdrawal(database, sp09IdentityCollections, {
      expectedWechatAppId: config.expectedWechatAppId,
      clock: config.clock ?? Date.now,
      async readVerifiedWechatIdentity() {
        const context = config.getWXContext();
        if (typeof context !== 'object' || context === null || Array.isArray(context)
          || !Object.hasOwn(context, 'APPID') || !Object.hasOwn(context, 'OPENID')
          || !('APPID' in context) || !('OPENID' in context)) return null;
        return { appId: context.APPID, openId: context.OPENID };
      },
    });
    return createIdentityWithdrawalEvent(store.dependencies, config.signingKey)(event);
  };
}
