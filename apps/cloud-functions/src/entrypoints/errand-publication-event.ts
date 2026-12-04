import { parseCommandEnvelope } from '../../../../packages/shared/src/contracts/command';
import type { ResolveAccountIdentityPorts } from '../../../../packages/shared/src/application/resolve-account-identity';
import type {
  CloudBasePublicationTransaction,
  createCloudBaseErrandPublication,
  PublicationAuthorization,
} from '../adapters/errand-cloudbase-publication';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN } from '../adapters/private-address-book-cloudbase-transaction-runner';

interface ErrandPublicationEventDependencies<T> {
  readonly expectedWechatAppId: string;
  /** The ordinary function runtime supplies wx-server-sdk getWXContext for each invocation. */
  readonly getWXContext: () => unknown;
  readonly publicationAuthorization: Omit<PublicationAuthorization<T>,
    'expectedWechatAppId' | 'readVerifiedWechatIdentity'>;
  readonly findWechatAccountBindings: ResolveAccountIdentityPorts['findWechatAccountBindings'];
}

export type ErrandPublicationEventResult =
  | { readonly status: 'succeeded'; readonly requestId: string; readonly objectId: string }
  | { readonly status: 'unknown'; readonly requestId: string }
  | { readonly status: 'rejected' | 'failed'; readonly requestId?: string; readonly code: string };

export function createErrandPublicationEventHandler<T extends CloudBasePublicationTransaction>(
  service: ReturnType<typeof createCloudBaseErrandPublication<T>>,
  dependencies: ErrandPublicationEventDependencies<T>,
) {
  return async (event: unknown): Promise<ErrandPublicationEventResult> => {
    if (!isRecord(event) || !Object.hasOwn(event, 'command') || !Object.hasOwn(event, 'mode')
      || (event.mode !== 'publish' && event.mode !== 'query')) {
      return { status: 'rejected', code: 'invalid-event' };
    }
    const envelope = parseCommandEnvelope(event.command);
    if (!envelope.ok || envelope.value.operation !== 'errand.publish') {
      return { status: 'rejected', code: 'invalid-command' };
    }
    const { requestId } = envelope.value;
    const identity = {
      expectedWechatAppId: dependencies.expectedWechatAppId,
      readVerifiedWechatIdentity: async () => {
        const context = dependencies.getWXContext();
        return isRecord(context) && Object.hasOwn(context, 'APPID') && Object.hasOwn(context, 'OPENID')
          ? { appId: context.APPID, openId: context.OPENID }
          : null;
      },
    };

    try {
      if (event.mode === 'query') {
        return toEventResult(await service.query(event.command, {
          ...identity,
          findWechatAccountBindings: dependencies.findWechatAccountBindings,
        }), requestId);
      }
      const result = await service.publish(event.command, { ...dependencies.publicationAuthorization, ...identity });
      return toEventResult(result.kind === 'handled' ? result.result : result, requestId);
    } catch (error) {
      if (event.mode === 'publish' && isRecord(error) && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown', requestId };
      }
      return { status: 'failed', requestId, code: 'publication-unavailable' };
    }
  };
}

function toEventResult(outcome: { readonly kind: string }, requestId: string): ErrandPublicationEventResult {
  if ((outcome.kind === 'published' || outcome.kind === 'replayed')
    && 'objectId' in outcome && typeof outcome.objectId === 'string'
    && 'requestId' in outcome && typeof outcome.requestId === 'string') {
    return { status: 'succeeded', requestId: outcome.requestId, objectId: outcome.objectId };
  }
  if (outcome.kind === 'unknown') return { status: 'unknown', requestId };
  const reason = 'reason' in outcome ? outcome.reason : undefined;
  if (outcome.kind === 'identity-unavailable' || outcome.kind === 'binding-unavailable'
    || (outcome.kind === 'identity-denied' && (reason === 'identity-unavailable' || reason === 'binding-unavailable'))
    || (outcome.kind === 'qualification-denied' && reason === 'qualification-unavailable')) {
    return { status: 'failed', requestId, code: 'publication-unavailable' };
  }
  return {
    status: 'rejected', requestId,
    code: outcome.kind === 'invalid-command' && reason === 'errand-attachments-disabled' ? reason : outcome.kind,
  };
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
