import { createCloudBaseIdentityWithdrawal, sp09IdentityCollections,
  type CloudBaseIdentityDatabase, type CloudBaseIdentityTransaction,
} from '../adapters/identity-withdrawal-cloudbase';
import { createIdentityWithdrawalEvent } from './identity-withdrawal-event';
import { protectIdentityWithdrawal } from '../adapters/identity-withdrawal-envelope';

export function createSp09IdentityWithdrawalMain<T extends CloudBaseIdentityTransaction>(
  database: CloudBaseIdentityDatabase<T>, config: {
    readonly expectedWechatAppId: string;
    readonly signingKey: string;
    readonly envelopePrivateKeyPem: string;
    readonly getWXContext: () => unknown;
    readonly clock?: () => number;
    readonly withdrawalsEnabled?: () => boolean;
  },
) {
  if (!/^wx[0-9a-f]{16}$/.test(config.expectedWechatAppId)) throw new Error('SP09_INVALID_WECHAT_APP_ID');
  return protectIdentityWithdrawal(config.envelopePrivateKeyPem, async (event: unknown) => {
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
    return createIdentityWithdrawalEvent({
      ...store.dependencies,
      withdrawalsEnabled: config.withdrawalsEnabled,
    }, config.signingKey)(event);
  });
}
