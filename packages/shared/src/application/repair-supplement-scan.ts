import { buildRepairMainCommission, repairRevisionWindow, supplementEligibility, supplementId,
  supplementRow, supplementSnapshot, supplementTime } from './repair-supplement';

const queryVersion = 1;
const defaultBatchSize = 20;
const maxBatchSize = 50;
const maxPages = 3;
const maxDispatches = 60;
const maxReviews = 3;
const leaseMs = 30_000;
const retryMinutes = [1, 5, 15] as const;

export interface RepairScanItem {
  readonly tradeId: string;
  readonly dueAt: number;
  readonly pendingId?: string;
  readonly sourceRevision?: string;
}
type Status = 'unstarted' | 'started' | 'succeeded' | 'expired' | 'deferred' | 'unknown' | 'rejected';
type Result = { readonly processed: number; readonly deferred: number; readonly nextCursor?: string; readonly error?: 'SCAN_INCOMPLETE' };
type Entry = { readonly item: RepairScanItem; readonly status: Status };
interface Page {
  readonly entries: readonly Entry[];
  readonly more: boolean;
}
export interface RepairScanCheckpoint {
  readonly version: typeof queryVersion;
  readonly round: string;
  readonly roundSequence: number;
  readonly at: number;
  readonly view: string;
  readonly watermark: string;
  readonly cursor: string | null;
  readonly after?: RepairScanItem;
  readonly page?: Page;
  readonly pages: number;
  readonly dispatched: number;
  readonly reviews: number;
  readonly fenceRevision: number;
  readonly owner?: string;
  readonly leaseUntil?: number;
  readonly last?: { readonly round: string; readonly requestId: string; readonly inputCursor: string | null; readonly batchSize: number; readonly result: Result };
}
export interface RepairScanParked {
  readonly item: RepairScanItem;
  readonly status: 'deferred' | 'unknown' | 'rejected' | 'succeeded' | 'expired';
  readonly attempts: number;
  readonly unknownAt?: number;
  readonly retryAt?: number;
}
export interface RepairScanSource<T> {
  /** Fixed candidate view, including independent commit sequence for changes even before the last key.
   * Must allocate fresh candidate capacity and reconcile with bounded keyset sweeps across views. */
  readonly open: (tx: T, at: number, previousWatermark: string | undefined,
    discover: (tradeId: string) => Promise<RepairScanItem | null>) => Promise<{ view: string; watermark: string }>;
  /** Return at most limit rows. Parked items are excluded until changed, except unknown and rejected
   * items, which require read-only resolution before they can enter this stream again. */
  readonly page: (tx: T, view: string, after: RepairScanItem | undefined, limit: number) => Promise<{ items: readonly RepairScanItem[]; more: boolean }>;
  readonly listDueReviews: (tx: T, at: number, limit: number) => Promise<readonly RepairScanParked[]>;
}
interface Ports<T> {
  readonly source: RepairScanSource<T>;
  readonly atomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly now: () => number;
  readonly token: () => string;
  readonly read: (tx: T) => Promise<RepairScanCheckpoint | null>;
  readonly write: (tx: T, checkpoint: RepairScanCheckpoint, exists: boolean) => Promise<void>;
  readonly park: (tx: T, item: RepairScanParked) => Promise<void>;
  readonly inspect: (tx: T, item: RepairScanItem) => Promise<'succeeded' | 'expired' | 'unknown'>;
  readonly discover: (tx: T, tradeId: string, at: number) => Promise<RepairScanItem | null>;
  readonly scan: (item: RepairScanItem, guard: (tx: T) => Promise<'allowed' | 'deferred' | 'rejected'>) => Promise<{ status: string }>;
}

function compare(left: RepairScanItem, right: RepairScanItem) {
  return left.dueAt - right.dueAt || (left.tradeId < right.tradeId ? -1 : Number(left.tradeId > right.tradeId));
}
function terminal(status: Status) { return status === 'succeeded' || status === 'expired'; }
const incomplete = { processed: 0, deferred: 0, error: 'SCAN_INCOMPLETE' } as const;

function validItem(item: unknown, at: number): item is RepairScanItem {
  return supplementRow(item) && supplementId(item.tradeId) && supplementTime(item.dueAt) && item.dueAt < at
    && (item.pendingId === undefined || supplementId(item.pendingId))
    && (item.sourceRevision === undefined || supplementId(item.sourceRevision));
}

function bounded(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

export function validRepairScanCheckpoint(value: unknown): value is RepairScanCheckpoint {
  if (!supplementRow(value) || value.version !== queryVersion || !supplementId(value.round)
    || !supplementTime(value.roundSequence) || !supplementTime(value.at) || !supplementId(value.view)
    || !supplementId(value.watermark) || !bounded(value.pages, maxPages) || !bounded(value.dispatched, maxDispatches)
    || !bounded(value.reviews, maxReviews) || !bounded(value.fenceRevision, Number.MAX_SAFE_INTEGER)
    || (value.cursor !== null && (!supplementId(value.cursor) || !value.after))
    || (value.owner === undefined ? value.leaseUntil !== undefined : !supplementId(value.owner) || !supplementTime(value.leaseUntil))) return false;
  const at = value.at;
  let previous: RepairScanItem | undefined;
  if (value.after !== undefined) {
    if (!validItem(value.after, at)) return false;
    previous = value.after;
  }
  if (value.last !== undefined) {
    const last = value.last;
    if (!supplementRow(last) || !supplementId(last.round) || !supplementId(last.requestId)
      || (last.inputCursor !== null && !supplementId(last.inputCursor)) || !bounded(last.batchSize, maxBatchSize)
      || last.batchSize === 0 || !supplementRow(last.result) || !bounded(last.result.processed, maxBatchSize)
      || !bounded(last.result.deferred, maxBatchSize) || last.result.processed + last.result.deferred > maxBatchSize
      || (last.result.nextCursor ?? null) !== value.cursor
      || (last.result.error !== undefined && last.result.error !== 'SCAN_INCOMPLETE')) return false;
  } else if (value.cursor !== null || value.after !== undefined || value.pages !== 0) return false;
  if (value.page === undefined) return true;
  const page = value.page;
  if (!supplementRow(page) || typeof page.more !== 'boolean' || !Array.isArray(page.entries)
    || page.entries.length > maxBatchSize || (page.more && !page.entries.length)) return false;
  const ids = new Set<string>();
  let remaining = maxDispatches - value.dispatched;
  for (const entry of page.entries) {
    if (!supplementRow(entry) || !validItem(entry.item, at) || ids.has(entry.item.tradeId)
      || (previous && compare(previous, entry.item) >= 0)
      || typeof entry.status !== 'string' || !['unstarted', 'started', 'succeeded', 'expired', 'deferred', 'unknown', 'rejected'].includes(entry.status)) return false;
    if (entry.status === 'unstarted') remaining--;
    ids.add(entry.item.tradeId);
    previous = entry.item;
  }
  return remaining >= 0;
}

export function parseRepairScanInput(value: unknown) {
  if (!supplementRow(value) || !Object.keys(value).every(key => key === 'cursor' || key === 'batchSize')) return null;
  const batchSize = value.batchSize === undefined ? defaultBatchSize : value.batchSize;
  if (typeof batchSize !== 'number' || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > maxBatchSize
    || (value.cursor !== undefined && (typeof value.cursor !== 'string' || !/^[\w-]{1,128}$/.test(value.cursor)))) return null;
  return { batchSize, cursor: value.cursor ?? null };
}

export function createRepairSupplementScan<T>(p: Ports<T>) {
  async function inspect(item: RepairScanItem) {
    try { return await p.atomic(tx => p.inspect(tx, item)); }
    catch { return 'unknown' as const; }
  }
  return async (input: NonNullable<ReturnType<typeof parseRepairScanInput>>, round: string, roundSequence: number, requestId: string): Promise<Result> => {
    const owner = p.token();
    let resumeCursor: string | null = null;
    function owns(state: RepairScanCheckpoint | null): state is RepairScanCheckpoint {
      return state?.owner === owner && (state.leaseUntil ?? 0) > p.now();
    }
    function change(update: (tx: T, state: RepairScanCheckpoint) => Promise<RepairScanCheckpoint>) {
      return p.atomic(async tx => {
        const state = await p.read(tx);
        if (!owns(state)) throw new Error('REPAIR_SCAN_FENCE_LOST');
        const next = await update(tx, state);
        await p.write(tx, next, true);
        return next;
      });
    }
    try {
      const claim = await p.atomic(async tx => {
        const previous = await p.read(tx);
        const now = p.now();
        if (!supplementTime(now) || (previous && previous.version !== queryVersion)) return { result: incomplete };
        if (previous && (roundSequence < previous.roundSequence || (roundSequence === previous.roundSequence && previous.round !== round)
          || (roundSequence > previous.roundSequence && previous.round === round))) return { result: incomplete };
        if (previous?.last?.requestId === requestId && previous.last.inputCursor === input.cursor
          && previous.last.batchSize === input.batchSize && previous.last.round === round) return { result: previous.last.result };
        if (previous?.owner && (previous.leaseUntil ?? 0) > now) return { result: incomplete };
        if ((previous?.cursor ?? null) !== input.cursor) return { result: incomplete };
        const nextRound = previous?.round !== round;
        if (!nextRound && !previous?.cursor && previous?.last) return { result: incomplete };
        if (!nextRound && previous && (previous.pages >= maxPages || previous.dispatched >= maxDispatches)) {
          return { result: { ...incomplete, ...(previous.cursor ? { nextCursor: previous.cursor } : {}) } };
        }
        // A view may span several scheduler rounds. Exhausted views restart at an independent source watermark.
        const base = previous && (previous.cursor || previous.page || !previous.last) ? previous
          : { version: queryVersion, round, roundSequence, at: now,
            ...await p.source.open(tx, now, previous?.watermark, id => p.discover(tx, id, now)),
            cursor: null, pages: 0, dispatched: 0, reviews: 0, fenceRevision: 0 } as const;
        if (!supplementId(base.view) || !supplementId(base.watermark)) return { result: incomplete };
        const state: RepairScanCheckpoint = { ...base, round, roundSequence, pages: nextRound ? 0 : base.pages,
          dispatched: nextRound ? 0 : base.dispatched, reviews: nextRound ? 0 : base.reviews, owner, leaseUntil: now + leaseMs };
        await p.write(tx, state, previous !== null);
        return { state };
      });
      if (!claim.state) return claim.result;
      const base = claim.state;
      resumeCursor = base.cursor;
      const reviewLimit = maxReviews - base.reviews;
      const reviews = reviewLimit > 0 ? await p.atomic(tx => p.source.listDueReviews(tx, p.now(), reviewLimit)) : [];
      if (reviews.length > reviewLimit || new Set(reviews.map(review => review.item.tradeId)).size !== reviews.length) {
        throw new Error('REPAIR_SCAN_REVIEW_BUDGET');
      }
      for (const review of reviews) {
        if (review.status !== 'unknown' || !bounded(review.attempts, retryMinutes.length - 1) || !supplementTime(review.unknownAt)
          || !validItem(review.item, review.unknownAt) || review.retryAt !== review.unknownAt + retryMinutes[review.attempts] * 60_000
          || review.retryAt > p.now()) {
          throw new Error('REPAIR_SCAN_REVIEW_UNCONFIRMED');
        }
        await change(async (_tx, state) => ({ ...state, reviews: state.reviews + 1 }));
        const status = await inspect(review.item);
        const attempts = review.attempts + 1;
        const unknownAt = review.unknownAt;
        await change(async (tx, state) => {
          // Preserve rejected/manual audit entries and the terminal evidence outside the current page.
          await p.park(tx, { item: review.item, attempts, status, unknownAt,
            ...(status === 'unknown' && attempts < retryMinutes.length ? { retryAt: unknownAt + retryMinutes[attempts] * 60_000 } : {}) });
          return state;
        });
      }
      const active = base.page ? base : await change(async (tx, state) => {
        const limit = Math.min(input.batchSize, maxDispatches - state.dispatched);
        const { items, more } = await p.source.page(tx, state.view, state.after, limit);
        if (items.length > limit || (more && !items.length) || new Set(items.map(item => item.tradeId)).size !== items.length
          || items.some((item, index) => !validItem(item, state.at)
            || ((items[index - 1] ?? state.after) && compare(items[index - 1] ?? state.after!, item) >= 0))) {
          throw new Error('REPAIR_SCAN_PAGE_UNCONFIRMED');
        }
        return { ...state, page: { entries: items.map(item => ({ item, status: 'unstarted' })), more } };
      });
      for (const [index, entry] of (active.page?.entries ?? []).entries()) {
        // New rows are explicitly unstarted. Recovery first reads the original transaction for started rows.
        if (terminal(entry.status) || entry.status === 'unknown' || entry.status === 'rejected' || entry.status === 'deferred') continue;
        let status: Status = entry.status;
        if (status === 'started') status = await inspect(entry.item);
        else {
          await change(async (_tx, state) => {
            if (state.dispatched >= maxDispatches) throw new Error('REPAIR_SCAN_DISPATCH_BUDGET');
            return replace(state, index, 'started', state.dispatched + 1);
          });
          try {
            const result = await p.scan(entry.item, async tx => {
              const state = await p.read(tx);
              if (!owns(state)) return 'rejected';
              const current = await p.discover(tx, entry.item.tradeId, p.now());
              if (!current || compare(current, entry.item) !== 0 || current.pendingId !== entry.item.pendingId) return 'deferred';
              if (!owns(state)) return 'rejected';
              // The guard is part of the single-trade write set, so takeover and stale execution conflict.
              await p.write(tx, { ...state, fenceRevision: state.fenceRevision + 1 }, true);
              return 'allowed';
            });
            status = result.status === 'succeeded' || result.status === 'expired' || result.status === 'deferred'
              || result.status === 'rejected' ? result.status : await inspect(entry.item);
          } catch { status = await inspect(entry.item); }
        }
        await change(async (tx, state) => {
          const at = p.now();
          if (status === 'unknown' || status === 'deferred' || status === 'rejected') await p.park(tx, {
            item: entry.item, status, attempts: 0, ...(status === 'unknown' ? { unknownAt: at, retryAt: at + retryMinutes[0] * 60_000 } : {}),
          });
          return replace(state, index, status, state.dispatched);
        });
      }
      const completed = await change(async (_tx, state) => {
        const page = state.page;
        if (!page) throw new Error('REPAIR_SCAN_PAGE_UNCONFIRMED');
        const processed = page.entries.filter(entry => terminal(entry.status)).length;
        const cursor = page.more ? p.token() : null;
        const result: Result = { processed, deferred: page.entries.length - processed,
          ...(cursor ? { nextCursor: cursor } : {}),
          ...(page.entries.some(entry => entry.status === 'unknown' || entry.status === 'rejected') ? { error: 'SCAN_INCOMPLETE' } : {}) };
        return { ...state, cursor, after: page.entries.at(-1)?.item ?? state.after, pages: state.pages + 1,
          page: undefined, owner: undefined, leaseUntil: undefined,
          last: { round, requestId, inputCursor: input.cursor, batchSize: input.batchSize, result } };
      });
      return completed.last?.result ?? incomplete;
    } catch { return resumeCursor ? { ...incomplete, nextCursor: resumeCursor } : incomplete; }
    finally {
      try {
        await p.atomic(async tx => {
          const state = await p.read(tx);
          if (state?.owner === owner) await p.write(tx, { ...state, owner: undefined, leaseUntil: undefined }, true);
        });
      } catch { /* The durable lease expires if its release response is lost. */ }
    }
  };
}

function replace(state: RepairScanCheckpoint, index: number, status: Status, dispatched: number): RepairScanCheckpoint {
  if (!state.page || !state.page.entries[index]) throw new Error('REPAIR_SCAN_PAGE_UNCONFIRMED');
  return { ...state, dispatched, page: { ...state.page,
    entries: state.page.entries.map((entry, i) => i === index ? { ...entry, status } : entry) } };
}

export function discoverRepairScanItem(trade: unknown, settlement: unknown, pending: unknown, at: number) {
  if (!supplementRow(trade) || !supplementId(trade._id) || trade.state !== 'ended'
    || (trade.firstFeeAtEnd !== 'unknown' && trade.firstFeeAtEnd !== 'pending')) return null;
  const eligible = supplementEligibility(trade, settlement, at);
  if (!eligible) throw new Error('REPAIR_SCAN_ELIGIBILITY_UNCONFIRMED');
  if (!eligible.until) return null;
  const pendingId = trade.pendingFeeId;
  if (pendingId != null) {
    if (!supplementId(pendingId) || !supplementRow(pending) || pending._id !== pendingId || pending.tradeId !== trade._id
      || pending.state !== 'pending' || !supplementTime(pending.supplementSubmittedAt) || pending.supplementSubmittedAt > eligible.until
      || !supplementTime(pending.expiresAt) || pending.expiresAt !== pending.supplementSubmittedAt + repairRevisionWindow) {
      throw new Error('REPAIR_SCAN_DEADLINE_UNCONFIRMED');
    }
    return pending.expiresAt < at ? { tradeId: trade._id, dueAt: pending.expiresAt, pendingId } : null;
  }
  return eligible.until < at ? { tradeId: trade._id, dueAt: eligible.until } : null;
}

export function inspectRepairScanItem(item: RepairScanItem, trade: unknown, settlement: unknown, main: unknown, pending: unknown, now: number) {
  if (!supplementRow(trade) || trade._id !== item.tradeId) return 'unknown' as const;
  if (supplementRow(main) && supplementTime(main.formedAt) && main.formedAt <= now && trade.pendingFeeId == null) {
    const eligible = supplementEligibility(trade, settlement, main.formedAt);
    const expected = eligible?.until && main.formedAt > eligible.until && buildRepairMainCommission(trade, eligible.settlement, main.formedAt);
    if (expected && supplementSnapshot(expected, main)) return 'succeeded' as const;
  }
  if (main == null && item.pendingId && supplementRow(pending) && pending._id === item.pendingId && pending.tradeId === item.tradeId
    && pending.state === 'expired' && pending.expiresAt === item.dueAt && supplementTime(pending.closedAt)
    && pending.closedAt > item.dueAt && pending.closedAt <= now && pending.closeReason === 'supplement-revision-timeout'
    && trade.pendingFeeId !== item.pendingId) return 'expired' as const;
  return 'unknown' as const;
}
