import type { CommandErrorCategory, CommandResult } from './result';
import { parseCommandResult } from './result';
import type { CommandEnvelope } from './command';
export interface NotificationNotice {
  readonly noticeId: string;
  readonly version: number;
  readonly summary: string;
  readonly template: string;
  readonly generatedAt: number;
  readonly readAt?: number;
}

export interface NotificationListQuery {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly objectId: 'me';
  readonly operation: 'list';
  readonly payload: { readonly unreadOnly?: boolean; readonly cursor?: string };
}
export type NotificationReadCommand = CommandEnvelope<Readonly<Record<string, never>>, 'read'> & { readonly expectedVersion: number };
export interface NotificationOriginalQuery {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly objectId: string;
  readonly operation: 'getResult';
  readonly payload: { readonly module: 'notification'; readonly originalOperation: 'read'; readonly originalOperationKey: string };
}
export type NotificationCloudRequest =
  | { readonly module: 'notification'; readonly request: NotificationListQuery | NotificationReadCommand }
  | { readonly module: 'operation'; readonly request: NotificationOriginalQuery };
export interface NotificationListValue {
  readonly items: readonly NotificationNotice[];
  readonly unreadCount: number;
  readonly nextCursor?: string;
}
export interface NotificationReadValue { readonly readAt: number; readonly version: number }
export type NotificationOriginalValue = { readonly original: CommandResult<NotificationReadValue> };

export type NotificationRoute = 'list' | 'read' | 'result';
export interface NotificationHttpRoute {
  readonly module: 'notification' | 'operation';
  readonly operation: 'list' | 'read' | 'getResult';
}
const notificationPaths: Readonly<Record<string, NotificationHttpRoute>> = {
  '/api/v1/notification/list': { module: 'notification', operation: 'list' },
  '/api/v1/notification/read': { module: 'notification', operation: 'read' },
  '/api/v1/operation/getResult': { module: 'operation', operation: 'getResult' },
};
export function resolveNotificationHttpRoute(path: string): NotificationHttpRoute | null {
  return Object.hasOwn(notificationPaths, path) ? notificationPaths[path] ?? null : null;
}
export function resolveNotificationRoute(module: unknown, operation: unknown): NotificationRoute | null {
  if (module === 'notification' && operation === 'list') return 'list';
  if (module === 'notification' && operation === 'read') return 'read';
  if (module === 'operation' && operation === 'getResult') return 'result';
  return null;
}
export function notificationRouteError(requestId: string, category: CommandErrorCategory, code: string): CommandResult<unknown> {
  return { status: 'rejected', requestId, error: { category, code, requestId } };
}
/** Project application outcomes into the public response without forwarding storage rows. */
export function formatNotificationOutcome(mode: NotificationRoute, outcome: unknown, requestId: string): CommandResult<unknown> {
  const unknown: CommandResult<unknown> = { status: 'unknown', requestId };
  const reject = (category: CommandErrorCategory, code: string) => notificationRouteError(requestId, category, code);
  if (!record(outcome)) return unknown;
  switch (outcome.kind) {
    case 'listed': {
      if (mode !== 'list' || !Array.isArray(outcome.items) || !Number.isSafeInteger(outcome.unreadCount) || (outcome.unreadCount as number) < 0) return unknown;
      const items = [];
      for (const n of outcome.items) {
        if (!record(n) || typeof n.noticeId !== 'string' || !positive(n.version) || typeof n.summary !== 'string'
          || typeof n.template !== 'string' || !positive(n.generatedAt) || (n.readAt !== undefined && !positive(n.readAt))) return unknown;
        items.push({ noticeId: n.noticeId, version: n.version, summary: n.summary, template: n.template,
          generatedAt: n.generatedAt, ...(n.readAt === undefined ? {} : { readAt: n.readAt }) });
      }
      return { status: 'succeeded', requestId, value: { items, unreadCount: outcome.unreadCount,
        ...(typeof outcome.nextCursor === 'string' ? { nextCursor: outcome.nextCursor } : {}) } };
    }
    case 'read':
      if (mode !== 'read' || typeof outcome.requestId !== 'string' || !outcome.requestId || !positive(outcome.readAt) || !positive(outcome.version)) return unknown;
      return { status: 'succeeded', requestId: outcome.requestId, value: { readAt: outcome.readAt, version: outcome.version } };
    case 'found': {
      if (mode !== 'result') return unknown;
      const parsed = parseCommandResult(outcome.original);
      if (!parsed.ok || parsed.value.status !== 'succeeded' || !record(parsed.value.value)
        || !positive(parsed.value.value.readAt) || !positive(parsed.value.value.version)) return unknown;
      return { status: 'succeeded', requestId, value: { original: { status: 'succeeded', requestId: parsed.value.requestId,
        value: { readAt: parsed.value.value.readAt, version: parsed.value.value.version } } } };
    }
    case 'unknown': return unknown;
    case 'invalid-command': return reject('invalid-input', 'INVALID_FIELD');
    case 'cursor-invalid': return reject('invalid-input', 'CURSOR_INVALID');
    case 'notice-not-visible': return reject('forbidden', 'NOTICE_NOT_VISIBLE');
    case 'forbidden': return reject('forbidden', mode === 'result' ? 'RESULT_NOT_VISIBLE' : 'ACCESS_DENIED');
    case 'stale-or-invalid': return reject('version-conflict', 'VERSION_CONFLICT');
    case 'payload-mismatch': return reject('business-rejected', 'OPERATION_KEY_REUSED');
    case 'unavailable': return { status: 'failed', requestId,
      error: { category: 'dependency-failure', code: 'DEPENDENCY_UNAVAILABLE', requestId } };
    default: return unknown;
  }
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
