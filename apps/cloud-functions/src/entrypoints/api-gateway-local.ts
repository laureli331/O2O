import type { CommandResult } from '../../../../packages/shared/src/contracts/result';
import { notificationRouteError, resolveNotificationHttpRoute } from '../../../../packages/shared/src/contracts/notification-route-result';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';
import { webCreditOperation, type createErrandCaseCreditApproval } from '../../../../packages/shared/src/application/errand-case-credit-approval';
import type { createLocalNotificationRouter } from './notification-router-local';
import type { createLocalRepairRouter } from './repair-router-local';

type NotificationRouter = ReturnType<typeof createLocalNotificationRouter>;
export interface GatewayHttpResponse {
  readonly statusCode: number;
  readonly headers: { readonly 'Content-Type': 'application/json' };
  readonly body: string;
}
export interface GatewayFallback {
  readonly http: (method: string, path: string, body: string, context: unknown) => Promise<GatewayHttpResponse>;
  readonly cloud: (event: unknown, context: unknown) => Promise<unknown>;
}
type WebCredit = ReturnType<typeof createErrandCaseCreditApproval>;

async function webCreditHttp(approve: WebCredit, method: string, path: string, body: string, context: unknown) {
  const command = path === '/admin/v1/admin/' + webCreditOperation;
  if (!command && path !== '/admin/v1/operation/getResult') return transport(404, 'NOT_FOUND');
  if (method !== 'POST') return transport(405, 'METHOD_NOT_ALLOWED');
  let request: unknown;
  try { request = JSON.parse(body); } catch { return transport(400, 'INVALID_REQUEST_ENVELOPE'); }
  if (!hasRequestId(request) || request.operation !== (command ? webCreditOperation : 'getResult'))
    return transport(400, 'INVALID_REQUEST_ENVELOPE');
  const result = await approve(request, context);
  if (result.status === 'succeeded' || result.status === 'unknown') return response(result);
  const category = result.status === 'unauthenticated' || result.status === 'forbidden' ? result.status
    : result.status === 'invalid' ? 'invalid-input' : result.status === 'stale' ? 'version-conflict' : 'business-rejected';
  const code = result.status === 'unauthenticated' ? 'SESSION_EXPIRED' : 'CASE_CREDIT_' + result.status.toUpperCase();
  return response({ status: 'rejected', requestId: request.requestId, error: { requestId: request.requestId, category, code } });
}

export function createLocalApiGateway(router: NotificationRouter, fallback?: GatewayFallback,
  repair?: ReturnType<typeof createLocalRepairRouter>, webCredit?: WebCredit) {
  return {
    async http(method: string, path: string, body: string, context: unknown): Promise<GatewayHttpResponse> {
      if (webCredit && path.startsWith('/admin/v1/')) return webCreditHttp(webCredit, method, path, body, context);
      if (webCredit && path === '/api/v1/admin/' + webCreditOperation) return transport(404, 'NOT_FOUND');
      if (repair?.ownsHttp(path, body)) {
        const result = await repair.http(method, path, body, context);
        if (result) return result;
        return fallback ? fallback.http(method, path, body, context) : transport(404, 'NOT_FOUND');
      }
      const route = resolveNotificationHttpRoute(path);
      if (!route) return fallback ? fallback.http(method, path, body, context) : transport(404, 'NOT_FOUND');
      if (method !== 'POST') return transport(405, 'METHOD_NOT_ALLOWED');
      let request: unknown;
      try { request = JSON.parse(body); } catch { return transport(400, 'INVALID_REQUEST_ENVELOPE'); }
      if (!hasRequestId(request)) return transport(400, 'INVALID_REQUEST_ENVELOPE');
      if (request.operation !== route.operation) return response(notificationRouteError(request.requestId, 'invalid-input', 'INVALID_OBJECT'));
      if (route.module === 'operation') {
        const query = parseOperationResultQuery(request);
        if (!query) return response(notificationRouteError(request.requestId, 'invalid-input', 'INVALID_FIELD'));
        if (webCredit && query.payload.module === 'admin') return transport(404, 'NOT_FOUND');
        const target = resultTarget(request);
        if (target === 'invalid') return response(notificationRouteError(request.requestId, 'invalid-input', 'INVALID_FIELD'));
        if (target === 'other') return fallback ? fallback.http(method, path, body, context) : transport(404, 'NOT_FOUND');
      }
      const result = await router.http(method, path, request, context);
      return result ? response(result) : transport(400, 'INVALID_REQUEST_ENVELOPE');
    },
    async cloud(event: unknown, context: unknown): Promise<unknown> {
      if (repair?.ownsCloud(event)) {
        const result = await repair.cloud(event, context);
        if (result !== undefined) return result;
        return fallback ? fallback.cloud(event, context) : { transportError: 'ROUTE_NOT_FOUND' };
      }
      // Preserve legacy envelopes for routes owned by other modules.
      if (!record(event)) return fallback ? fallback.cloud(event, context) : { transportError: 'ROUTE_NOT_FOUND' };
      let moduleField;
      try { moduleField = Object.getOwnPropertyDescriptor(event, 'module'); }
      catch { return { transportError: 'INVALID_REQUEST_ENVELOPE' }; }
      if (webCredit && moduleField && 'value' in moduleField && moduleField.value === 'admin')
        return { transportError: 'ROUTE_NOT_FOUND' };
      if (!moduleField || !('value' in moduleField) || (moduleField.value !== 'notification' && moduleField.value !== 'operation')) {
        return fallback ? fallback.cloud(event, context) : { transportError: 'ROUTE_NOT_FOUND' };
      }
      const module = moduleField.value as 'notification' | 'operation';
      // The shared operation route belongs to this router only for notification results.
      if (module === 'operation') {
        let requestField;
        let target;
        try {
          if (Object.keys(event).some(key => key !== 'module' && key !== 'request')) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
          requestField = Object.getOwnPropertyDescriptor(event, 'request');
          if (!requestField || !('value' in requestField) || !record(requestField.value)) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
          const id = Object.getOwnPropertyDescriptor(requestField.value, 'requestId');
          if (!id || !('value' in id) || typeof id.value !== 'string' || !id.value || id.value.trim() !== id.value) {
            return { transportError: 'INVALID_REQUEST_ENVELOPE' };
          }
          const query = dataQuery(requestField.value) && parseOperationResultQuery(requestField.value);
          if (!query) {
            return notificationRouteError(id.value, 'invalid-input', 'INVALID_FIELD');
          }
          if (webCredit && query.payload.module === 'admin') return { transportError: 'ROUTE_NOT_FOUND' };
          target = resultTargetFromEventRequest(requestField.value);
        } catch { return { transportError: 'INVALID_REQUEST_ENVELOPE' }; }
        if (target === 'other') {
          return fallback ? fallback.cloud(event, context) : { transportError: 'ROUTE_NOT_FOUND' };
        }
      }
      let envelope: Record<string, unknown>;
      let request: Record<string, unknown>;
      try {
        if (!record(event) || Object.keys(event).some(k => k !== 'module' && k !== 'request')
          || !Object.hasOwn(event, 'module') || !Object.hasOwn(event, 'request')) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        envelope = snapshot(event);
        if (!record(envelope.request)) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        request = snapshot(envelope.request);
        if (!hasRequestId(request)) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        // Snapshot the query payload before using its routing fields.
        if (envelope.module === 'operation' && request.operation === 'getResult' && record(request.payload)) {
          request = { ...request, payload: snapshot(request.payload) };
        }
      } catch { return { transportError: 'INVALID_REQUEST_ENVELOPE' }; }
      const operation = request.operation;
      if (envelope.module !== module) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
      if (module === 'notification' && operation !== 'list' && operation !== 'read') {
        return notificationRouteError(request.requestId as string, 'invalid-input', 'INVALID_OBJECT');
      }
      if (module === 'operation' && resultTarget(request) !== 'notification') {
        return notificationRouteError(request.requestId as string, 'invalid-input', 'INVALID_FIELD');
      }
      return await router.cloud({ module, request }, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
    },
  };
}
function resultTarget(request: Record<string, unknown>): 'notification' | 'invalid' | 'other' {
  if (request.operation !== 'getResult' || !record(request.payload)
    || typeof request.payload.module !== 'string' || !request.payload.module.trim()
    || typeof request.payload.originalOperation !== 'string' || !request.payload.originalOperation.trim()
    || typeof request.payload.originalOperationKey !== 'string' || !request.payload.originalOperationKey.trim()) return 'invalid';
  if (request.payload.module !== 'notification') return 'other';
  return request.payload.originalOperation === 'read' ? 'notification' : 'invalid';
}
function resultTargetFromEventRequest(request: Record<string, unknown>): 'notification' | 'invalid' | 'other' {
  // Inspect data properties without invoking untrusted accessors before forwarding a legacy event.
  const operation = Object.getOwnPropertyDescriptor(request, 'operation');
  const payload = Object.getOwnPropertyDescriptor(request, 'payload');
  if (!operation || !('value' in operation) || operation.value !== 'getResult'
    || !payload || !('value' in payload) || !record(payload.value)) return 'invalid';
  const module = Object.getOwnPropertyDescriptor(payload.value, 'module');
  if (!module || !('value' in module) || typeof module.value !== 'string' || !module.value.trim()) return 'invalid';
  const original = Object.getOwnPropertyDescriptor(payload.value, 'originalOperation');
  const key = Object.getOwnPropertyDescriptor(payload.value, 'originalOperationKey');
  if (!original || !('value' in original) || typeof original.value !== 'string' || !original.value.trim()
    || !key || !('value' in key) || typeof key.value !== 'string' || !key.value.trim()) return 'invalid';
  if (module.value !== 'notification') return 'other';
  return operation.value === 'getResult' && original && 'value' in original && original.value === 'read' ? 'notification' : 'invalid';
}
function dataQuery(request: Record<string, unknown>): boolean {
  const payload = Object.getOwnPropertyDescriptor(request, 'payload');
  return Object.keys(request).every(key => {
    const field = Object.getOwnPropertyDescriptor(request, key);
    return !!field && 'value' in field;
  }) && !!payload && 'value' in payload && record(payload.value)
    && Object.keys(payload.value).every(key => {
      const field = Object.getOwnPropertyDescriptor(payload.value, key);
      return !!field && 'value' in field;
    });
}
function hasRequestId(value: unknown): value is Record<string, unknown> & { requestId: string } {
  if (!record(value) || !Object.hasOwn(value, 'requestId')) return false;
  const id = value.requestId;
  return typeof id === 'string' && !!id && id.trim() === id;
}
function snapshot(value: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(value).map(key => [key, value[key]]));
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function transport(statusCode: number, code: string): GatewayHttpResponse {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code } }) };
}
function response(result: CommandResult<unknown>): GatewayHttpResponse {
  const statusCode = result.status === 'rejected'
    ? result.error.category === 'invalid-input' ? 400 : result.error.category === 'unauthenticated' ? 401
      : result.error.category === 'forbidden' ? 403 : 409
    : result.status === 'failed' ? 502 : 200;
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) };
}
