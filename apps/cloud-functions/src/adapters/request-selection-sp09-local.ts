import { createCloudBaseSp09AccountAccess, sp09IdentityCollections } from './identity-withdrawal-cloudbase';
import {
  createCloudBasePrivateAddressBookTransactionRunner,
  type CloudBaseF09TransactionDatabase,
} from './private-address-book-cloudbase-transaction-runner';
import { queryCloudBaseRequestSelection, type CloudBaseSelectionQueryPorts } from './request-selection-cloudbase-query';
import { createLocalCloudBaseSelectionRecords } from './request-selection-cloudbase-records';
import {
  createCloudBaseRequestSelectionSubmit,
  type SelectionSubmitPorts,
  type SelectionTransaction,
} from './request-selection-cloudbase-submit';
import { sha256Utf8Hex } from './sha256-utf8';

/** Local assembly. A future entrypoint must verify the WeChat-only invocation boundary before supplying context. */
export function createLocalSp09RequestSelection(
  database: CloudBaseF09TransactionDatabase<SelectionTransaction>,
  options: {
    readonly expectedWechatAppId: string;
    readonly getWXContext: () => unknown;
    readonly nowMilliseconds: () => number;
    readonly business: Pick<SelectionSubmitPorts, 'insertAuthorization' | 'insertNotificationIntent'>;
    readonly recovery: Pick<CloudBaseSelectionQueryPorts, 'runReadOnly'>;
  },
) {
  const { expectedWechatAppId } = options;
  if (!/^wx[0-9a-f]{16}$/.test(expectedWechatAppId)) throw new Error('SELECTION_INVALID_WECHAT_APP_ID');
  const { readBinding, readQualification, writeControl } = createCloudBaseSp09AccountAccess<SelectionTransaction>(sp09IdentityCollections);
  const { readDemandForQuery, ...selectionRecords } = createLocalCloudBaseSelectionRecords(
    (tx, accountId) => readQualification(tx, accountId, true),
  );
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);

  function invocationIdentity() {
    const identity = readWechatContext(options.getWXContext);
    return { expectedWechatAppId, readVerifiedWechatIdentity: async () => identity };
  }

  return {
    submit(input: unknown) {
      return createCloudBaseRequestSelectionSubmit(sha256Utf8Hex, {
        ...options.business,
        ...selectionRecords,
        ...invocationIdentity(),
        ...writeControl,
        sha256Utf8Hex,
        nowMilliseconds: options.nowMilliseconds,
        runAtomic,
        findBindingsForWrite: (tx, principal) => readBinding(tx, principal, true),
        readPublisherQualification: (tx, accountId) => readQualification(tx, accountId, true),
      })(input);
    },
    query(input: unknown) {
      return queryCloudBaseRequestSelection(input, {
        ...options.recovery,
        readDemandForQuery,
        ...invocationIdentity(),
        sha256Utf8Hex,
        findBindingsForRead: (view, principal) => readBinding(view, principal, true),
      });
    },
  };
}

function readWechatContext(getWXContext: () => unknown) {
  try {
    const context = getWXContext();
    if (typeof context === 'object' && context !== null && !Array.isArray(context)
      && 'APPID' in context && Object.hasOwn(context, 'APPID')
      && 'OPENID' in context && Object.hasOwn(context, 'OPENID')) {
      return { appId: context.APPID, openId: context.OPENID };
    }
  } catch {
    return null;
  }
  return null;
}
