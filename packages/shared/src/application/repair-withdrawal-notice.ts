import { repairApplicationId, repairApplicationRevisionId } from './repair-application-version';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';

export interface WithdrawalNoticePorts<T> {
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly now: () => number;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly runReadOnly: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly readIntent: (tx: T, id: string) => Promise<unknown>;
  readonly readApplication: (tx: T, id: string) => Promise<unknown>;
  readonly readApplicationRevision: (tx: T, id: string) => Promise<unknown>;
  readonly readDemand: (tx: T, id: string) => Promise<unknown>;
  readonly readRound: (tx: T, id: string) => Promise<unknown>;
  readonly readDemandRevision: (tx: T, id: string) => Promise<unknown>;
  readonly readNotice: (tx: T, id: string) => Promise<unknown>;
  readonly createNotice: (tx: T, id: string, row: object) => Promise<void>;
  readonly markDelivered: (tx: T, id: string, at: number) => Promise<void>;
}

export function withdrawalNoticeId(eventId: string, sha256: IdempotencySha256Utf8Hex) {
  const hash = sha256(JSON.stringify(['o2o.application.withdrawn.message', 1, eventId]));
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('WITHDRAW_NOTICE_INVALID_KEY');
  return 'application_withdraw_message_v1_' + hash;
}
export function isWithdrawalEventId(value: unknown): value is string {
  return typeof value === 'string' && /^application_withdraw_notice_v1_[a-f0-9]{64}$/.test(value);
}
export function isWithdrawalNoticeId(value: unknown): value is string {
  return typeof value === 'string' && /^application_withdraw_message_v1_[a-f0-9]{64}$/.test(value);
}

async function inspect<T>(tx: T, id: string, p: WithdrawalNoticePorts<T>) {
  if (!isWithdrawalEventId(id)) throw new Error('WITHDRAW_NOTICE_INVALID');
  const i = await p.readIntent(tx, id);
  if (!record(i) || i._id !== id || i.eventKey !== id || i.eventType !== 'application-withdrawn'
    || i.channel !== 'in-app' || !identifier(i.applicationId) || !identifier(i.applicationRevisionId)
    || !identifier(i.roundId) || !identifier(i.objectId) || !identifier(i.recipientId)
    || !identifier(i.requestId) || !positive(i.sourceVersion) || i.sourceVersion < 2 || !positive(i.createdAtMs)
    || (i.state !== 'pending' && i.state !== 'delivered')) throw new Error('WITHDRAW_NOTICE_INVALID');
  const hash = p.sha256(JSON.stringify(['o2o.application.withdrawn.notice', 1, i.applicationRevisionId, i.recipientId]));
  if (id !== 'application_withdraw_notice_v1_' + hash) throw new Error('WITHDRAW_NOTICE_INVALID');
  const a = await p.readApplication(tx, i.applicationId);
  if (!record(a) || a._id !== i.applicationId || a.objectId !== i.objectId || a.demandId !== i.objectId
    || a.roundId !== i.roundId || !identifier(a.applicantAccountId) || !positive(a.version) || a.version < i.sourceVersion
    || a._id !== repairApplicationId(i.roundId, a.applicantAccountId, p.sha256)
    || (a.version === i.sourceVersion && (a.status !== 'withdrawn' || a.activeRevisionId !== i.applicationRevisionId))) {
    throw new Error('WITHDRAW_NOTICE_INVALID');
  }
  const r = await p.readApplicationRevision(tx, i.applicationRevisionId);
  if (!record(r) || r._id !== i.applicationRevisionId
    || r._id !== repairApplicationRevisionId(i.applicationId, i.sourceVersion, p.sha256)
    || r.applicationId !== i.applicationId || r.revision !== i.sourceVersion || r.action !== 'withdraw'
    || r.createdAt !== i.createdAtMs || !identifier(r.demandRevisionId)
    || !positive(r.timeVersion) || !positive(r.priceVersion)) throw new Error('WITHDRAW_NOTICE_INVALID');
  const d = await p.readDemand(tx, i.objectId);
  if (!record(d) || d._id !== i.objectId || d.kind !== 'repair' || d.ownerAccountId !== i.recipientId) {
    throw new Error('WITHDRAW_NOTICE_INVALID');
  }
  const round = await p.readRound(tx, i.roundId);
  if (!record(round) || round._id !== i.roundId || round.demandId !== i.objectId
    || !positive(round.roundNo) || round.roundNo !== a.round) throw new Error('WITHDRAW_NOTICE_INVALID');
  const revision = await p.readDemandRevision(tx, r.demandRevisionId);
  if (!record(revision) || revision._id !== r.demandRevisionId || revision.demandId !== i.objectId
    || revision.timeVersion !== r.timeVersion || revision.priceVersion !== r.priceVersion) throw new Error('WITHDRAW_NOTICE_INVALID');
  const noticeId = withdrawalNoticeId(id, p.sha256);
  const notice = await p.readNotice(tx, noticeId);
  if (i.state === 'pending' ? notice !== null : !matchesNotice(notice, noticeId, id, i.recipientId, i.deliveredAtMs)) {
    throw new Error('WITHDRAW_NOTICE_UNCONFIRMED');
  }
  return { intent: i, noticeId };
}

export async function consumeRepairWithdrawalNotice<T>(id: string, p: WithdrawalNoticePorts<T>) {
  return p.runAtomic(async tx => {
    const { intent, noticeId } = await inspect(tx, id, p);
    if (intent.state === 'delivered') return 'replayed' as const;
    const at = p.now();
    if (!positive(at) || !positive(intent.createdAtMs) || at < intent.createdAtMs) throw new Error('WITHDRAW_NOTICE_INVALID_TIME');
    await p.createNotice(tx, noticeId, { eventId: id, recipientId: intent.recipientId, version: 1,
      template: 'application-withdrawn', summary: '有申请已撤回', generatedAtMs: at, readAtMs: null });
    await p.markDelivered(tx, id, at);
    return 'delivered' as const;
  });
}
export async function queryRepairWithdrawalNotice<T>(id: string, p: WithdrawalNoticePorts<T>) {
  return p.runReadOnly(async tx => {
    const { intent } = await inspect(tx, id, p);
    return intent.state === 'delivered' ? 'delivered' as const : 'pending' as const;
  });
}
export async function readOwnRepairWithdrawalNotice<T>(tx: T, id: string, accountId: string, p: WithdrawalNoticePorts<T>) {
  if (!isWithdrawalNoticeId(id)) return null;
  const n = await p.readNotice(tx, id);
  if (!record(n) || !isWithdrawalEventId(n.eventId) || n.recipientId !== accountId
    || withdrawalNoticeId(n.eventId, p.sha256) !== id || !matchesNotice(n, id, n.eventId, accountId, n.generatedAtMs)) return null;
  const { intent, noticeId } = await inspect(tx, n.eventId, p);
  if (intent.state !== 'delivered' || intent.recipientId !== accountId || noticeId !== id) return null;
  return { noticeId: id, version: n.version, template: 'application-withdrawn' as const,
    summary: '有申请已撤回', generatedAtMs: n.generatedAtMs, readAtMs: n.readAtMs };
}
function matchesNotice(n: unknown, id: string, eventId: string, recipientId: unknown, at: unknown): n is Record<string, unknown> {
  return record(n) && n._id === id && n.eventId === eventId && n.recipientId === recipientId
    && n.template === 'application-withdrawn' && n.summary === '有申请已撤回'
    && positive(at) && n.generatedAtMs === at && ((n.version === 1 && n.readAtMs === null)
      || (n.version === 2 && positive(n.readAtMs) && n.readAtMs >= at));
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function identifier(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
