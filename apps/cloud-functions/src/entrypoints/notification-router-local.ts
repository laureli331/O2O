import type { CommandResult } from '../../../../packages/shared/src/contracts/result';
import { formatNotificationOutcome, notificationRouteError, resolveNotificationRoute } from '../../../../packages/shared/src/contracts/notification-route-result';

type Handler = (request: unknown, context: unknown) => Promise<unknown>;
interface NotificationHandlers { readonly list: Handler; readonly read: Handler; readonly result: Handler }

/** Local transport adapter. A null result means no valid tracking ID was supplied. */
export function createLocalNotificationRouter(handlers: NotificationHandlers) {
  async function dispatch(module: unknown, input: unknown, context: unknown, expectedOperation?: string): Promise<CommandResult<unknown> | null> {
    let request: Record<string, unknown>;
    try {
      if (!record(input)) return null;
      request = Object.fromEntries(Object.keys(input).map(key => [key, input[key]]));
    } catch { return null; }
    const requestId = request.requestId;
    if (typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) return null;
    const operation = request.operation;
    const mode = resolveNotificationRoute(module, operation);
    if (!mode || (expectedOperation !== undefined && operation !== expectedOperation)) {
      return notificationRouteError(requestId, 'invalid-input', 'INVALID_OBJECT');
    }
    try {
      const outcome = await handlers[mode](request, context);
      return formatNotificationOutcome(mode, outcome, requestId);
    } catch {
      // A write may have committed. Never turn an unclassified error into a definitive failure.
      return { status: 'unknown', requestId };
    }
  }
  return {
    cloud: async (event: unknown, context: unknown) => {
      try {
        if (!record(event) || Object.keys(event).some(k => k !== 'module' && k !== 'request')
          || !Object.hasOwn(event, 'module') || !Object.hasOwn(event, 'request')) return null;
        const { module, request } = event;
        return dispatch(module, request, context);
      } catch { return null; }
    },
    http: async (method: string, path: string, request: unknown, context: unknown) => {
      if (method !== 'POST') return dispatch(null, request, context);
      if (path === '/api/v1/notification/list') return dispatch('notification', request, context, 'list');
      if (path === '/api/v1/notification/read') return dispatch('notification', request, context, 'read');
      if (path === '/api/v1/operation/getResult') return dispatch('operation', request, context, 'getResult');
      return dispatch(null, request, context);
    },
  };
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
