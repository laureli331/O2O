import { isCurrentErrandRatingContentCandidate } from './errand-rating';
import { createIdempotencyDocumentId } from '../contracts/idempotency';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const pos = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const score = (v: unknown): v is number => pos(v) && v <= 5;

/** The supplied ports must resolve authority and safety from trusted server facts. */
export interface ErrandPublicationPorts<T> {
  runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readRating: (tx: T, id: string) => Promise<unknown>;
  readVersion: (tx: T, id: string) => Promise<unknown>;
  readSummary: (tx: T, id: string) => Promise<unknown>;
  updateRating: (tx: T, id: string, patch: Row) => Promise<void>;
  updateVersion: (tx: T, id: string, patch: Row) => Promise<void>;
  updateSummary: (tx: T, id: string, patch: Row) => Promise<void>;
  readReviewer: (tx: T, context: unknown) => Promise<{ id: string; permissions: readonly string[] } | null>;
  readSafety: (tx: T, versionId: string) => Promise<unknown>;
  readReceipt: (tx: T, id: string) => Promise<unknown>;
  createReceipt: (tx: T, id: string, value: Row) => Promise<void>;
  appendAudit: (tx: T, value: Row) => Promise<void>;
  sha256: (value: string) => string;
  now: () => number;
  // Resolves an authorized card reference, including anonymous visibility where permitted.
  resolveProfile: (tx: T, ref: string, context: unknown, role: string) => Promise<{ personId: string; emptyCutoffAt?: number } | null>;
  // Complete, scoped list of valid ratings, ordered by firstSubmittedAt descending then ID descending.
  listRatings: (tx: T, personId: string, role: string) => Promise<readonly unknown[]>;
  publicImage: (tx: T, versionId: string, fileId: string) => Promise<string | null>;
  readReply?: (tx: T, id: string) => Promise<unknown>;
  encode: (scope: string, value: readonly unknown[]) => string;
  decode: (scope: string, cursor: string) => unknown;
}

export function createErrandRatingPublication<T>(p: ErrandPublicationPorts<T>) {
  const summaryId = (person: string, role: string) => 'rating_summary_' + p.sha256(JSON.stringify(['o2o.rating.summary.v1', person, 'errand', role]));
  async function review(input: { requestId: string; objectId: string; expectedVersion: number; operationKey: string; decision: '通过' | '拒绝'; reason: string }, context: unknown) {
    if (!id(input.requestId) || !id(input.objectId) || !pos(input.expectedVersion) || !id(input.operationKey)
      || !['通过','拒绝'].includes(input.decision) || !id(input.reason) || [...input.reason].length > 1000) return { status: 'invalid' } as const;
    return p.runAtomic(async tx => {
      const reviewer = await p.readReviewer(tx, context);
      if (!reviewer || !id(reviewer.id) || !reviewer.permissions.includes('review.rating.decide')) return { status: 'forbidden' } as const;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([reviewer.id, input.objectId]),
        operation: 'admin.review.rating', operationKey: input.operationKey }, p.sha256);
      if (!claim.ok) return { status: 'invalid' } as const;
      const digest = p.sha256(JSON.stringify([input.expectedVersion, input.decision, input.reason]));
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== reviewer.id || prior.objectId !== input.objectId
          || prior.operation !== 'admin.review.rating' || prior.digest !== digest || !row(prior.value)) return { status: 'conflict' } as const;
        const v = prior.value;
        if (!row(v.target) || v.target.type !== 'rating' || v.target.id !== input.objectId || !pos(v.version)
          || v.state !== input.decision || (v.publishedId !== undefined && v.publishedId !== input.objectId))
          return { status: 'conflict' } as const;
        return { status: 'succeeded', value: { target: { type: 'rating', id: input.objectId }, version: v.version,
          state: v.state, ...(v.publishedId === input.objectId ? { publishedId: input.objectId } : {}) } } as const;
      }
      const version = await p.readVersion(tx, input.objectId);
      if (!row(version) || version._id !== input.objectId || version.version !== input.expectedVersion || !id(version.ratingId))
        return { status: 'stale' } as const;
      const rating = await p.readRating(tx, version.ratingId);
      if (!isCurrentErrandRatingContentCandidate(rating, version) || !row(rating) || !id(rating.subjectPersonId)
        || !['客户','服务方'].includes(String(rating.subjectRole))) return { status: 'stale' } as const;
      const safety = await p.readSafety(tx, input.objectId);
      // Only a trusted result for this exact version can authorize approval.
      if (input.decision === '通过' && (!row(safety) || safety.versionId !== input.objectId || safety.state !== '通过'))
        return { status: 'safety-unconfirmed' } as const;
      const key = summaryId(rating.subjectPersonId, String(rating.subjectRole));
      const summary = await p.readSummary(tx, key);
      if (!row(summary) || summary._id !== key || summary.personId !== rating.subjectPersonId || summary.kind !== 'errand'
        || summary.subjectRole !== rating.subjectRole || !pos(summary.sourceVersion) || !pos(summary.version))
        throw Error('ERRAND_RATING_SUMMARY_INVALID');
      const at = p.now();
      if (!pos(at) || !Number.isSafeInteger(summary.sourceVersion + 1) || !Number.isSafeInteger(summary.version + 1))
        throw Error('ERRAND_RATING_TIME_INVALID');
      if (!Number.isSafeInteger(input.expectedVersion + 1)) throw Error('ERRAND_RATING_VERSION_INVALID');
      const versionPatch = { reviewState: input.decision, reviewReason: input.reason, reviewedAt: at, updatedAt: at, version: input.expectedVersion + 1 };
      const ratingPatch = { pendingContentId: null, ...(input.decision === '通过' ? { publicContentId: input.objectId } : {}), updatedAt: at };
      const summaryPatch = { sourceVersion: summary.sourceVersion + 1, version: summary.version + 1, updatedAt: at, cutoffAt: at };
      await p.updateVersion(tx, input.objectId, versionPatch);
      await p.updateRating(tx, version.ratingId, ratingPatch);
      await p.updateSummary(tx, key, summaryPatch);
      const value = { target: { type: 'rating', id: input.objectId }, version: input.expectedVersion + 1, state: input.decision,
        ...(input.decision === '通过' ? { publishedId: input.objectId } : {}) };
      const receipt = { _id: claim.documentId, accountId: reviewer.id, objectId: input.objectId,
        operation: 'admin.review.rating', digest, requestId: input.requestId, value };
      await p.createReceipt(tx, claim.documentId, receipt);
      await p.appendAudit(tx, { _id: 'rating_audit_' + claim.documentId, actorId: reviewer.id,
        targetId: input.objectId, action: 'admin.review.rating', decision: input.decision, createdAt: at });
      const matches = (expected: Row, actual: unknown) => row(actual) && Object.entries(expected)
        .every(([k,v]) => JSON.stringify(actual[k]) === JSON.stringify(v));
      if (!matches(versionPatch, await p.readVersion(tx, input.objectId))
        || !matches(ratingPatch, await p.readRating(tx, version.ratingId))
        || !matches(summaryPatch, await p.readSummary(tx, key))
        || !matches(receipt, await p.readReceipt(tx, claim.documentId))) throw Error('ERRAND_RATING_REVIEW_UNCONFIRMED');
      return { status: 'succeeded', value } as const;
    });
  }
  async function list(ref: string, role: string, context: unknown, cursor?: string, sourceVersion?: number) {
    if (!id(ref) || !['客户','服务方'].includes(role) || (sourceVersion !== undefined && !pos(sourceVersion))
      || (cursor !== undefined && (!id(cursor) || sourceVersion === undefined))) return { status: 'invalid' } as const;
    return p.runAtomic(async tx => {
      const profile = await p.resolveProfile(tx, ref, context, role);
      if (!profile || !id(profile.personId)) return { status: 'forbidden' } as const;
      const key = summaryId(profile.personId, role);
      const summary = await p.readSummary(tx, key);
      if (summary === null) {
        if (!pos(profile.emptyCutoffAt)) return { status: 'unavailable' } as const;
        if ((await p.listRatings(tx, profile.personId, role)).length !== 0) throw Error('ERRAND_RATING_SUMMARY_INVALID');
        if (sourceVersion !== undefined && sourceVersion !== 1) return { status: 'version-changed' } as const;
        if (cursor !== undefined) return { status: 'invalid' } as const;
        return { status: 'succeeded', value: { summary: { count: 0, attitudeTotal: 0, efficiencyTotal: 0,
          communicationTotal: 0, sourceVersion: 1, cutoffAt: profile.emptyCutoffAt }, items: [] } } as const;
      }
      if (!row(summary) || summary._id !== key || summary.personId !== profile.personId || summary.kind !== 'errand'
        || summary.subjectRole !== role || !pos(summary.sourceVersion) || !pos(summary.count)
        || !scoreTotal(summary.attitudeTotal, summary.count) || !scoreTotal(summary.efficiencyTotal, summary.count)
        || !scoreTotal(summary.communicationTotal, summary.count) || !pos(summary.cutoffAt)) return { status: 'unavailable' } as const;
      const publicVersion = summary.sourceVersion + 1;
      if (!pos(publicVersion)) throw Error('ERRAND_RATING_VERSION_INVALID');
      if (sourceVersion !== undefined && sourceVersion !== publicVersion) return { status: 'version-changed' } as const;
      const scope = JSON.stringify(['rating.publicList', ref, 'errand', role, publicVersion]);
      let before: unknown = null;
      if (cursor !== undefined) {
        try { before = p.decode(scope, cursor); } catch { return { status: 'invalid' } as const; }
        if (!Array.isArray(before) || before.length !== 2 || !pos(before[0]) || !id(before[1])) return { status: 'invalid' } as const;
      }
      const raw = await p.listRatings(tx, profile.personId, role);
      const ratings = raw.filter(row).filter(r => r.state === 'active' && r.kind === 'errand' && r.subjectPersonId === profile.personId
        && r.subjectRole === role && id(r._id) && pos(r.firstSubmittedAt) && id(r.activeScoreId))
        .sort((a,b) => Number(b.firstSubmittedAt) - Number(a.firstSubmittedAt) || (String(a._id) < String(b._id) ? 1 : String(a._id) > String(b._id) ? -1 : 0));
      const after = Array.isArray(before) ? ratings.filter(r => Number(r.firstSubmittedAt) < Number(before[0])
        || (r.firstSubmittedAt === before[0] && String(r._id) < String(before[1]))) : ratings;
      const items: Row[] = [];
      for (const r of after.slice(0,20)) {
        const active = await p.readVersion(tx, String(r.activeScoreId));
        if (!row(active) || active._id !== r.activeScoreId || active.ratingId !== r._id
          || !score(active.attitude) || !score(active.efficiency) || !score(active.communication)) throw Error('ERRAND_RATING_SOURCE_INVALID');
        const item: Row = { ratingId: r._id, attitude: active.attitude, efficiency: active.efficiency,
          communication: active.communication, firstSubmittedAt: r.firstSubmittedAt };
        if (id(r.publicContentId)) {
          const published = await p.readVersion(tx, r.publicContentId);
          if (row(published) && published._id === r.publicContentId && published.ratingId === r._id && published.reviewState === '通过') {
            if (typeof published.body === 'string') item.body = published.body;
            if (Array.isArray(published.imageIds)) {
              const images: string[] = [];
              for (const file of published.imageIds.filter(id).slice(0,3)) {
                const image = await p.publicImage(tx, r.publicContentId, file);
                if (id(image)) images.push(image);
              }
              if (images.length) item.imageIds = images;
            }
          }
        }
        if (id(r.publicReplyId) && p.readReply) {
          const reply = await p.readReply(tx, r.publicReplyId);
          if (row(reply) && reply._id === r.publicReplyId && reply.ratingId === r._id
            && reply.state === '通过' && typeof reply.body === 'string') item.reply = reply.body;
        }
        items.push(item);
      }
      const last = after[19];
      return { status: 'succeeded', value: { summary: { count: summary.count, attitudeTotal: summary.attitudeTotal,
        efficiencyTotal: summary.efficiencyTotal, communicationTotal: summary.communicationTotal,
        sourceVersion: publicVersion, cutoffAt: summary.cutoffAt }, items,
        ...(after.length > 20 && last ? { nextCursor: p.encode(scope, [last.firstSubmittedAt, last._id]) } : {}) } } as const;
    });
  }
  return { review, list };
}
function scoreTotal(v: unknown, count: number) {
  return pos(v) && v >= count && v <= count * 5;
}
