import { readVerifiedInvocationIdentity } from './verified-invocation-identity';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';

interface LocalRepairGateway {
  readonly cloud: (event: unknown, context: unknown) => Promise<unknown>;
  readonly readWechatSession: (context: unknown) => Promise<unknown>;
  readonly readWechatDetail: (objectId: string, action: 'detail' | 'candidates', context: unknown) => Promise<unknown>;
  readonly roster?: (input: unknown, context: unknown) => Promise<unknown>;
}

interface Host {
  readonly expectedWechatAppId: string;
  readonly expectedEnvironmentId: string;
  readonly getWXContext: () => unknown;
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly bindContext: (context: object) => void;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}
function query(request: Record<string, unknown>) {
  return request.protocolVersion === 1 && Object.keys(request).length === 5
    && record(request.payload) && Object.keys(request.payload).length === 0;
}

function supported(module: string, request: Record<string, unknown>) {
  if (module === 'demand') return request.operation === 'publish';
  if (module === 'application') return ['submit', 'update', 'ackPolicy', 'withdraw', 'mine'].includes(String(request.operation));
  if (module === 'trade') return ['selectApplicant', 'get', 'list'].includes(String(request.operation));
  if (module !== 'operation') return false;
  const lookup = parseOperationResultQuery(request);
  if (!lookup) return false;
  const { module: original, originalOperation } = lookup.payload;
  return (original === 'demand' && originalOperation === 'publish')
    || (original === 'application' && ['submit', 'update', 'ackPolicy', 'withdraw'].includes(originalOperation))
    || (original === 'trade' && originalOperation === 'selectApplicant');
}

/** Local host only. The independent invocation verifier must bind this call, even on a reused instance. */
export function createWechatRepairEntrypoint(gateway: LocalRepairGateway, host: Host) {
  return async (event: unknown, context: unknown) => {
    const denied = { transportError: 'ACCESS_DENIED' } as const;
    try {
      if (!record(event) || !id(event.module) || !record(event.request) || !id(event.request.requestId)
        || !id(event.request.operation)
        || Object.keys(event).some(key => !['module', 'request', 'expectedAccountId'].includes(key))) return denied;
      const { request, module, expectedAccountId } = event;
      if (!id(request.objectId)) return denied;
      const verified = readVerifiedInvocationIdentity(host.readVerifiedInvocation(context), host.expectedWechatAppId, host.expectedEnvironmentId);
      const wx = host.getWXContext();
      if (!verified || !record(wx) || !['APPID', 'OPENID', 'ENV', 'SOURCE'].every(key => Object.hasOwn(wx, key))
        || wx.APPID !== verified.appId || wx.OPENID !== verified.openId
        || wx.ENV !== host.expectedEnvironmentId || wx.SOURCE !== 'wx_client') return denied;
      const identity = Object.freeze({ appId: verified.appId, openId: verified.openId,
        environmentId: host.expectedEnvironmentId, source: 'wechat-mini-program' });
      if (module === 'session' && request.operation === 'me' && request.objectId === 'me'
        && !Object.hasOwn(event, 'expectedAccountId') && query(request)) {
        host.bindContext(identity);
        const value = await gateway.readWechatSession(identity);
        return value ? { status: 'succeeded', requestId: request.requestId, value } : denied;
      }
      if (!id(expectedAccountId)) return denied;
      // The client supplies a precondition, never the identity used to resolve an account.
      const scoped = Object.freeze({ ...identity, expectedAccountId });
      host.bindContext(scoped);
      if (module === 'application' && request.operation === 'list' && gateway.roster) {
        const result = await gateway.roster(request, scoped);
        if (result !== null && result !== undefined) return result;
      }
      const action = module === 'demand' && request.operation === 'detail' ? 'detail'
        : module === 'application' && request.operation === 'list' ? 'candidates' : null;
      if (action) {
        if (!query(request)) return denied;
        const value = await gateway.readWechatDetail(request.objectId, action, scoped);
        return value ? { status: 'succeeded', requestId: request.requestId, value } : denied;
      }
      if (!supported(module, request)) return denied;
      return await gateway.cloud({ module, request }, scoped);
    } catch { return denied; }
  };
}
