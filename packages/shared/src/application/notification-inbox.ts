import { parseCommandEnvelope } from '../contracts/command';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import type { CommandResult } from '../contracts/result';
import type { NotificationNotice } from '../contracts/notification-route-result';

export type InboxNotice = NotificationNotice;
export interface InboxPorts<T> extends AccountWriteControlStore<T> {
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly now: () => number;
  readonly pageSize: number;
  readonly scanLimit: number;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly runReadOnly: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly listOwnerIds: (tx: T, account: string, offset: number, limit: number) => Promise<readonly string[]>;
  readonly readVerified: (tx: T, id: string, account: string) => Promise<InboxNotice | null>;
  readonly updateRead: (tx: T, id: string, at: number, version: number) => Promise<void>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly encodeCursor: (account: string, unread: boolean, at: number, id: string) => string;
  readonly decodeCursor: (account: string, unread: boolean, cursor: string) => { at: number; id: string } | null;
}

export async function listInbox<T>(input: unknown, resolveAccount: (tx: T) => Promise<string | null>, p: InboxPorts<T>) {
  const q = parseList(input);
  if (!q) return { kind: 'invalid-command' } as const;
  if ('invalidCursor' in q) return { kind: 'cursor-invalid' } as const;
  return p.runReadOnly(async tx => {
    const account = await resolveAccount(tx);
    if (!account) return { kind: 'forbidden' } as const;
    const cursor = q.cursor === undefined ? null : p.decodeCursor(account, q.unread, q.cursor);
    if (q.cursor !== undefined && !cursor) return { kind: 'cursor-invalid' } as const;
    const rows: InboxNotice[] = [];
    const seen = new Set<string>();
    let offset = 0;
    while (true) {
      const limit = Math.min(50, p.scanLimit + 1 - offset);
      const ids = await p.listOwnerIds(tx, account, offset, limit);
      if (ids.length > limit) throw new Error('INBOX_INVALID_SCAN');
      for (const id of ids) {
        if (!identifier(id) || seen.has(id)) throw new Error('INBOX_INVALID_SCAN');
        seen.add(id);
        const notice = await p.readVerified(tx, id, account);
        if (!notice || notice.noticeId !== id) throw new Error('INBOX_INVALID_NOTICE');
        rows.push(notice);
      }
      offset += ids.length;
      if (offset > p.scanLimit) throw new Error('INBOX_SCAN_LIMIT');
      if (ids.length < limit) break;
    }
    const unreadCount = rows.filter(n => n.readAt === undefined).length;
    const ordered = rows.filter(n => (!q.unread || n.readAt === undefined)
      && (!cursor || n.generatedAt < cursor.at || (n.generatedAt === cursor.at && n.noticeId < cursor.id)))
      .sort((a, b) => b.generatedAt - a.generatedAt || (a.noticeId === b.noticeId ? 0 : a.noticeId > b.noticeId ? -1 : 1));
    const items = ordered.slice(0, p.pageSize);
    const last = items[items.length - 1];
    return { kind: 'listed', items, unreadCount,
      ...(ordered.length > items.length && last ? { nextCursor: p.encodeCursor(account, q.unread, last.generatedAt, last.noticeId) } : {}) } as const;
  });
}

export async function markInboxRead<T>(input: unknown, resolveAccount: (tx: T) => Promise<string | null>, p: InboxPorts<T>, query = false) {
  const command = parseRead(input);
  if (!command) return { kind: 'invalid-command' } as const;
  const digest = p.sha256(JSON.stringify(['o2o.notification.read', 1, command.objectId, command.expectedVersion]));
  const run = query ? p.runReadOnly : p.runAtomic;
  return run(async tx => {
    const account = await resolveAccount(tx);
    if (!account) return { kind: 'forbidden' } as const;
    const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, command.objectId]),
      operation: 'notification.read', operationKey: command.operationKey }, p.sha256);
    if (!key.ok) throw new Error('INBOX_INVALID_KEY');
    const prior = await p.readReceipt(tx, key.documentId);
    if (prior !== null) {
      if (!record(prior) || prior._id !== key.documentId || prior.accountId !== account || prior.objectId !== command.objectId
        || prior.operation !== 'notification.read' || !identifier(prior.requestId)
        || !positive(prior.readAt) || !positive(prior.version)) return { kind: 'forbidden' } as const;
      const visible = await p.readVerified(tx, command.objectId, account);
      if (!visible || visible.readAt !== prior.readAt || visible.version !== prior.version) return { kind: 'forbidden' } as const;
      if (prior.digest !== digest) return { kind: 'payload-mismatch' } as const;
      if (prior.version !== command.expectedVersion && prior.version !== command.expectedVersion + 1) return { kind: 'forbidden' } as const;
      return { kind: 'read', requestId: prior.requestId, readAt: prior.readAt, version: prior.version } as const;
    }
    if (query) return { kind: 'unknown' } as const;
    const notice = await p.readVerified(tx, command.objectId, account);
    if (!notice) return { kind: 'notice-not-visible' } as const;
    if (notice.version !== command.expectedVersion) return { kind: 'stale-or-invalid' } as const;
    await claimAccountWriteControl(tx, account, p);
    let at = notice.readAt;
    let version = notice.version;
    if (at === undefined) {
      at = p.now();
      if (!positive(at) || at < notice.generatedAt || !Number.isSafeInteger(version + 1)) throw new Error('INBOX_INVALID_TIME');
      version++;
      await p.updateRead(tx, notice.noticeId, at, version);
    }
    await p.createReceipt(tx, key.documentId, { accountId: account, objectId: command.objectId, requestId: command.requestId,
      expectedVersion: command.expectedVersion,
      operation: 'notification.read', digest, readAt: at, version });
    return { kind: 'read', requestId: command.requestId, readAt: at, version } as const;
  });
}

/** PRD 01.08 for notification.read only. No write or implicit replay. */
export async function getInboxOriginalResult<T>(input: unknown, resolveAccount: (tx: T) => Promise<string | null>, p: InboxPorts<T>) {
  const q = parseOriginalQuery(input);
  if (!q) return { kind: 'invalid-command' } as const;
  return p.runReadOnly(async tx => {
    const account = await resolveAccount(tx);
    if (!account) return { kind: 'forbidden' } as const;
    const notice = await p.readVerified(tx, q.objectId, account);
    if (!notice) return { kind: 'forbidden' } as const;
    const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, q.objectId]),
      operation: 'notification.read', operationKey: q.operationKey }, p.sha256);
    if (!key.ok) throw new Error('INBOX_INVALID_KEY');
    const prior = await p.readReceipt(tx, key.documentId);
    if (prior === null) return { kind: 'unknown' } as const;
    if (!record(prior) || prior._id !== key.documentId || prior.accountId !== account || prior.objectId !== q.objectId
      || prior.operation !== 'notification.read' || !identifier(prior.requestId)
      || !positive(prior.readAt) || !positive(prior.version) || prior.readAt !== notice.readAt
      || prior.version !== notice.version) return { kind: 'forbidden' } as const;
    // FR68 receipts did not store expectedVersion. Only these two transitions
    // can produce the verified current version, and the digest must match.
    const versions = Object.hasOwn(prior, 'expectedVersion') ? [prior.expectedVersion] : [prior.version - 1, prior.version];
    const matches = versions.filter(positive).filter(v => (prior.version === v || prior.version === v + 1)
      && p.sha256(JSON.stringify(['o2o.notification.read', 1, q.objectId, v])) === prior.digest);
    if (matches.length !== 1) return { kind: 'forbidden' } as const;
    const original: CommandResult<{ readAt: number; version: number }> = {
      status: 'succeeded', requestId: prior.requestId, value: { readAt: prior.readAt, version: prior.version },
    };
    return { kind: 'found', original } as const;
  });
}

function parseOriginalQuery(input: unknown): { objectId: string; operationKey: string } | null {
  try {
    const fields = ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'];
    if (!record(input) || Object.keys(input).some(k => !fields.includes(k)) || fields.some(k => !Object.hasOwn(input, k))) return null;
    const { protocolVersion, requestId, objectId, operation, payload } = input;
    if (protocolVersion !== 1 || !identifier(requestId) || !identifier(objectId) || operation !== 'getResult' || !record(payload)) return null;
    const keys = ['module', 'originalOperation', 'originalOperationKey'];
    if (Object.keys(payload).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(payload, k))) return null;
    const { module, originalOperation, originalOperationKey } = payload;
    if (module !== 'notification' || originalOperation !== 'read' || typeof originalOperationKey !== 'string'
      || !originalOperationKey.trim()) return null;
    return { objectId, operationKey: originalOperationKey };
  } catch { return null; }
}

function parseList(input: unknown): { unread: boolean; cursor?: string } | { invalidCursor: true } | null {
  try {
    const fields = ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'];
    if (!record(input) || Object.keys(input).some(k => !fields.includes(k))
      || fields.some(k => !Object.hasOwn(input, k))) return null;
    const { protocolVersion, requestId, objectId, operation, payload: p } = input;
    if (protocolVersion !== 1 || !identifier(requestId) || objectId !== 'me' || operation !== 'list' || !record(p)) return null;
    if (Object.keys(p).some(k => !['unreadOnly', 'cursor'].includes(k))) return null;
    const unread = p.unreadOnly, cursor = p.cursor;
    if (unread !== undefined && typeof unread !== 'boolean') return null;
    if (cursor !== undefined && !identifier(cursor)) return { invalidCursor: true };
    return { unread: unread ?? false, ...(cursor === undefined ? {} : { cursor }) };
  } catch { return null; }
}
function parseRead(input: unknown) {
  try {
    const parsed = parseCommandEnvelope(input);
    if (!parsed.ok || parsed.value.operation !== 'read' || !identifier(parsed.value.requestId) || !positive(parsed.value.expectedVersion)
      || !identifier(parsed.value.objectId) || !record(parsed.value.payload) || Object.keys(parsed.value.payload).length !== 0) return null;
    return { ...parsed.value, expectedVersion: parsed.value.expectedVersion };
  } catch { return null; }
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function identifier(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
