import { validateRatingResponseText } from '../contracts/rating-response-text';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { parseCommandEnvelope } from '../contracts/command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { claimAccountWriteControl } from './claim-account-write-control';
import { readErrandRatingEligibility, type ErrandRatingPorts } from './errand-rating';
import type { ErrandPublicationPorts } from './errand-rating-publication';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const pos = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const same = (expected: Row, actual: unknown) => row(actual) && Object.entries(expected)
  .every(([k,v]) => JSON.stringify(actual[k]) === JSON.stringify(v));

export interface ErrandReplyPorts<T> extends ErrandRatingPorts<T> {
  readonly readReply: (tx: T, id: string) => Promise<unknown>;
  readonly insertReply: (tx: T, id: string, value: Row) => Promise<void>;
  readonly updateReply: (tx: T, id: string, value: Row) => Promise<void>;
  readonly latestReply: (tx: T, ratingId: string) => Promise<unknown>;
  readonly mineReviews: (tx: T, actor: string, side: '发出' | '收到') => Promise<readonly unknown[]>;
  readonly encode: (scope: string, value: readonly unknown[]) => string;
  readonly decode: (scope: string, cursor: string) => unknown;
  readonly readReviewer: ErrandPublicationPorts<T>['readReviewer'];
  readonly readSafety: ErrandPublicationPorts<T>['readSafety'];
  readonly appendAudit: ErrandPublicationPorts<T>['appendAudit'];
}

export function createErrandRatingReply<T>(p: ErrandReplyPorts<T>) {
  const hash = (v: unknown) => {
    const h = p.binding.sha256(JSON.stringify(v));
    if (!/^[a-f0-9]{64}$/.test(h)) throw Error('ERRAND_REPLY_HASH_INVALID');
    return h;
  };
  const reject = (requestId: string, code: string, category: 'forbidden' | 'business-rejected' | 'version-conflict' = 'business-rejected') =>
    ({ status: 'rejected', requestId, error: { requestId, code, category } } as const);
  async function boundRating(tx: T, ratingId: string, actor: string, side: '发出' | '收到') {
    const rating = await p.readRating(tx, ratingId);
    if (!row(rating) || rating._id !== ratingId || rating.kind !== 'errand' || rating.state !== 'active'
      || !id(rating.eligibilityId) || !pos(rating.version)) return null;
    const review = await p.readReview(tx, rating.eligibilityId);
    if (!row(review) || !id(review.authorId) || !id(review.subjectId)
      || (side === '发出' ? review.authorId : review.subjectId) !== actor) return null;
    const bound = await readErrandRatingEligibility(p, tx, rating.eligibilityId, review.authorId);
    if (!bound || bound.review.ratingId !== ratingId || rating.subjectPersonId !== bound.review.subjectPersonId
      || rating.subjectRole !== bound.review.subjectRole || !same(rating, await p.readForEligibility(tx, rating.eligibilityId))) return null;
    return { rating, review: bound.review, author: review.authorId, subject: bound.subject };
  }
  async function reply(input: unknown, lookup: boolean) {
    const parsed = lookup ? parseOperationResultQuery(input) : parseCommandEnvelope(input);
    if (!parsed || (lookup ? !('payload' in parsed) : false)) return null;
    const c = 'ok' in parsed ? (parsed.ok ? parsed.value : null) : parsed;
    if (!c || (lookup ? c.operation !== 'getResult' : c.operation !== 'reply')) return null;
    if (!row(c.payload)) return null;
    const key = lookup ? c.payload.originalOperationKey : ('operationKey' in c ? c.operationKey : undefined);
    if (!id(key) || (lookup && (c.payload.module !== 'rating' || c.payload.originalOperation !== 'reply'))) return null;
    const body = lookup ? null : validateRatingResponseText(c.payload.body);
    if (!lookup && (Object.keys(c.payload).some(k => k !== 'body') || !body?.ok
      || !('expectedVersion' in c) || !pos(c.expectedVersion))) return reject(c.requestId, 'INVALID_FIELD');
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      if (!actor) return reject(c.requestId, 'ACCESS_DENIED', 'forbidden');
      const bound = await boundRating(tx, c.objectId, actor, '收到');
      if (!bound) return lookup ? { status: 'unknown', requestId: c.requestId } as const : reject(c.requestId, 'ACCESS_DENIED', 'forbidden');
      const { rating, author } = bound;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, c.objectId]),
        operation: 'public.rating.reply', operationKey: key }, p.binding.sha256);
      if (!claim.ok) return reject(c.requestId, 'INVALID_FIELD');
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== actor || prior.objectId !== c.objectId
          || prior.operation !== 'rating.reply' || !id(prior.requestId) || !row(prior.value)
          || !id(prior.value.replyId) || !pos(prior.value.version) || prior.value.state !== '待检')
          return reject(c.requestId, 'RESULT_NOT_VISIBLE', 'forbidden');
        const saved = await p.readReply(tx, prior.value.replyId);
        if (!row(saved) || saved._id !== prior.value.replyId || saved.ratingId !== c.objectId || saved.authorId !== actor)
          return reject(c.requestId, 'RESULT_NOT_VISIBLE', 'forbidden');
        if (!lookup && body?.ok && prior.digest !== hash([('expectedVersion' in c ? c.expectedVersion : null), body.value]))
          return reject(c.requestId, 'OPERATION_KEY_CONFLICT');
        const original = { status: 'succeeded', requestId: prior.requestId,
          value: { replyId: prior.value.replyId, version: prior.value.version, state: '待检' } } as const;
        return lookup ? { status: 'succeeded', requestId: c.requestId, value: { original } } as const : original;
      }
      if (lookup) return { status: 'unknown', requestId: c.requestId } as const;
      if (!body?.ok || !('expectedVersion' in c) || !pos(c.expectedVersion)) return reject(c.requestId, 'INVALID_FIELD');
      if (!evaluateAccountQualification(actor, await p.readQualification(tx, actor)).qualified) return reject(c.requestId, 'ACCESS_DENIED', 'forbidden');
      if (rating.publicReplyId != null) return reject(c.requestId, 'REPLY_ALREADY_PUBLIC');
      if (rating.version !== c.expectedVersion) return reject(c.requestId, 'VERSION_CONFLICT', 'version-conflict');
      if (rating.pendingReplyId != null) return reject(c.requestId, 'REPLY_PENDING');
      const last = await p.latestReply(tx, c.objectId);
      if (last !== null && (!row(last) || last.ratingId !== c.objectId || last.authorId !== actor
        || last.state !== '拒绝' || !pos(last.revision))) throw Error('ERRAND_REPLY_SOURCE_INVALID');
      const revision = last === null ? 1 : Number((last as Row).revision) + 1;
      const version = c.expectedVersion + 1;
      const at = p.binding.nowMilliseconds();
      if (![revision,version,at].every(pos)) throw Error('ERRAND_REPLY_VERSION_INVALID');
      const replyId = 'rating_reply_' + hash(['o2o.errand.reply.v1', c.objectId, revision]);
      const value = { replyId, version, state: '待检' };
      const entry = { _id: replyId, ratingId: c.objectId, authorId: actor, revision, body: body.value,
        state: '待检', version: 1, createdAt: at, updatedAt: at, submittedAt: at };
      const patch = { pendingReplyId: replyId, version, updatedAt: at };
      const receipt = { _id: claim.documentId, accountId: actor, objectId: c.objectId, operation: 'rating.reply',
        requestId: c.requestId, digest: hash([c.expectedVersion, body.value]), value };
      await claimAccountWriteControl(tx, actor, p);
      await p.insertReply(tx, replyId, entry);
      await p.updateRating(tx, c.objectId, patch);
      await p.createReceipt(tx, claim.documentId, receipt);
      await p.notify(tx, { _id: 'rating_notice_' + hash([replyId,'submitted']), type: 'rating-reply-submitted',
        ratingId: c.objectId, recipientId: author, createdAt: at, state: 'pending' });
      if (!same(entry, await p.readReply(tx, replyId)) || !same(patch, await p.readRating(tx, c.objectId))
        || !same(receipt, await p.readReceipt(tx, claim.documentId))) throw Error('ERRAND_REPLY_UNCONFIRMED');
      return { status: 'succeeded', requestId: c.requestId, value } as const;
    });
  }

  async function review(input: { requestId: string; objectId: string; expectedVersion: number; operationKey: string;
    decision: '通过' | '拒绝'; reason: string }, context: unknown) {
    if (![input.requestId,input.objectId,input.operationKey,input.reason].every(id) || !pos(input.expectedVersion)
      || !['通过','拒绝'].includes(input.decision) || [...input.reason].length > 1000) return { status: 'invalid' } as const;
    return p.runAtomic(async tx => {
      const reviewer = await p.readReviewer(tx, context);
      if (!reviewer || !id(reviewer.id) || !reviewer.permissions.includes('review.reply.decide')) return { status: 'forbidden' } as const;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([reviewer.id, input.objectId]),
        operation: 'admin.review.reply', operationKey: input.operationKey }, p.binding.sha256);
      if (!claim.ok) return { status: 'invalid' } as const;
      const digest = hash([input.expectedVersion,input.decision,input.reason]);
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== reviewer.id || prior.objectId !== input.objectId
          || prior.operation !== 'admin.review.reply' || prior.digest !== digest || !row(prior.value)
          || !pos(prior.value.version) || prior.value.state !== input.decision) return { status: 'conflict' } as const;
        return { status: 'succeeded', value: { target: { type: 'reply', id: input.objectId }, version: prior.value.version,
          state: input.decision, ...(input.decision === '通过' ? { publishedId: input.objectId } : {}) } } as const;
      }
      const reply = await p.readReply(tx, input.objectId);
      if (!row(reply) || reply._id !== input.objectId || reply.version !== input.expectedVersion
        || reply.state !== '待检' || !id(reply.ratingId) || !id(reply.authorId)) return { status: 'stale' } as const;
      const bound = await boundRating(tx, reply.ratingId, reply.authorId, '收到');
      if (!bound || bound.rating.pendingReplyId !== input.objectId || bound.rating.publicReplyId != null) return { status: 'stale' } as const;
      const safety = await p.readSafety(tx, input.objectId);
      if (input.decision === '通过' && (!row(safety) || safety.versionId !== input.objectId || safety.state !== '通过'))
        return { status: 'safety-unconfirmed' } as const;
      const at = p.binding.nowMilliseconds();
      const version = input.expectedVersion + 1;
      const ratingVersion = Number(bound.rating.version) + 1;
      if (![at,version,ratingVersion].every(pos)) throw Error('ERRAND_REPLY_VERSION_INVALID');
      const replyPatch = { state: input.decision, reason: input.reason, reviewedAt: at, updatedAt: at, version };
      const ratingPatch = { pendingReplyId: null, ...(input.decision === '通过' ? { publicReplyId: input.objectId } : {}),
        version: ratingVersion, updatedAt: at };
      let summaryPatch: Row | null = null;
      let summaryId = '';
      if (input.decision === '通过') {
        summaryId = 'rating_summary_' + hash(['o2o.rating.summary.v1',bound.rating.subjectPersonId,'errand',bound.rating.subjectRole]);
        const summary = await p.readSummary(tx, summaryId);
        if (!row(summary) || summary._id !== summaryId || summary.personId !== bound.rating.subjectPersonId
          || summary.kind !== 'errand' || summary.subjectRole !== bound.rating.subjectRole || !pos(summary.version)
          || !pos(summary.sourceVersion) || !pos(summary.version + 1) || !pos(summary.sourceVersion + 1))
          throw Error('ERRAND_RATING_SUMMARY_INVALID');
        summaryPatch = { version: summary.version + 1, sourceVersion: summary.sourceVersion + 1, updatedAt: at, cutoffAt: at };
      }
      await p.updateReply(tx, input.objectId, replyPatch);
      await p.updateRating(tx, reply.ratingId, ratingPatch);
      if (summaryPatch) await p.writeSummary(tx, summaryId, summaryPatch, true);
      const value = { target: { type: 'reply', id: input.objectId }, version, state: input.decision,
        ...(input.decision === '通过' ? { publishedId: input.objectId } : {}) };
      const receipt = { _id: claim.documentId, accountId: reviewer.id, objectId: input.objectId,
        operation: 'admin.review.reply', digest, requestId: input.requestId, value };
      await p.createReceipt(tx, claim.documentId, receipt);
      await p.appendAudit(tx, { _id: 'rating_audit_' + claim.documentId, actorId: reviewer.id, targetId: input.objectId,
        action: 'admin.review.reply', decision: input.decision, createdAt: at });
      await p.notify(tx, { _id: 'rating_notice_' + hash([input.objectId,'reviewed']), type: 'rating-reply-reviewed',
        ratingId: reply.ratingId, recipientId: reply.authorId, createdAt: at, state: 'pending' });
      if (!same(replyPatch, await p.readReply(tx, input.objectId)) || !same(ratingPatch, await p.readRating(tx, reply.ratingId))
        || (summaryPatch && !same(summaryPatch, await p.readSummary(tx, summaryId)))
        || !same(receipt, await p.readReceipt(tx, claim.documentId))) throw Error('ERRAND_REPLY_UNCONFIRMED');
      return { status: 'succeeded', value } as const;
    });
  }

  async function mine(input: unknown) {
    if (!row(input) || Object.keys(input).some(k => !['protocolVersion','requestId','objectId','operation','payload'].includes(k))
      || input.protocolVersion !== 1 || !id(input.requestId) || input.objectId !== 'me' || input.operation !== 'mine'
      || !row(input.payload) || Object.keys(input.payload).some(k => !['side','cursor'].includes(k))
      || (input.payload.side !== '发出' && input.payload.side !== '收到')
      || (input.payload.cursor !== undefined && !id(input.payload.cursor))) return null;
    const requestId = input.requestId, side = input.payload.side, cursor = input.payload.cursor;
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      if (!actor) return reject(requestId, 'ACCESS_DENIED', 'forbidden');
      const scope = JSON.stringify(['rating.mine',actor,side]);
      let before: unknown = null;
      if (typeof cursor === 'string') {
        try { before = p.decode(scope, cursor); } catch { return reject(requestId, 'CURSOR_INVALID'); }
        if (!Array.isArray(before) || before.length !== 2 || !pos(before[0]) || !id(before[1])) return reject(requestId, 'CURSOR_INVALID');
      }
      const reviews = await p.mineReviews(tx, actor, side);
      const rows: { rating: Row; review: Row }[] = [];
      for (const r of reviews) {
        if (!row(r) || !id(r.ratingId)) continue;
        const bound = await boundRating(tx, r.ratingId, actor, side);
        if (bound && bound.review._id === r._id && pos(bound.rating.firstSubmittedAt)) rows.push(bound);
      }
      rows.sort((a,b) => Number(b.rating.firstSubmittedAt) - Number(a.rating.firstSubmittedAt)
        || (String(a.rating._id) < String(b.rating._id) ? 1 : String(a.rating._id) > String(b.rating._id) ? -1 : 0));
      const after = Array.isArray(before) ? rows.filter(({rating}) => Number(rating.firstSubmittedAt) < Number(before[0])
        || (rating.firstSubmittedAt === before[0] && String(rating._id) < String(before[1]))) : rows;
      const items: Row[] = [];
      for (const {rating,review} of after.slice(0,20)) {
        if (!id(rating.activeScoreId) || !pos(rating.editUntil) || (rating.editCount !== 0 && rating.editCount !== 1))
          throw Error('ERRAND_RATING_SOURCE_INVALID');
        const active = await p.readVersion(tx, rating.activeScoreId);
        const score = (v: unknown): v is number => pos(v) && v <= 5;
        if (!row(active) || active._id !== rating.activeScoreId || active.ratingId !== rating._id
          || !score(active.attitude) || !score(active.efficiency) || !score(active.communication)) throw Error('ERRAND_RATING_SOURCE_INVALID');
        const visible = side === '发出' ? active.reviewState : rating.publicContentId != null ? '通过' : '无图文';
        if (typeof visible !== 'string' || !['无图文','待检','待审','通过','拒绝','清空'].includes(visible)) throw Error('ERRAND_RATING_SOURCE_INVALID');
        const item: Row = { ratingId: rating._id, version: rating.version, kind: '跑腿', role: review.subjectRole,
          attitude: active.attitude, efficiency: active.efficiency, communication: active.communication,
          reviewState: visible, editCount: rating.editCount, editUntil: rating.editUntil };
        if (side === '发出' && active.reviewState === '拒绝' && typeof active.reviewReason === 'string') item.reason = active.reviewReason;
        if (side === '收到') {
          const last = await p.latestReply(tx, String(rating._id));
          if (row(last) && last.ratingId === rating._id && last.authorId === actor
            && typeof last.state === 'string' && ['待检','待审','通过','拒绝'].includes(last.state)) {
            item.replyState = last.state;
            if (last.state === '拒绝' && typeof last.reason === 'string') item.reason = last.reason;
          }
        }
        items.push(item);
      }
      const last = after[19];
      return { status: 'succeeded', requestId, value: { items,
        ...(after.length > 20 && last ? { nextCursor: p.encode(scope, [last.rating.firstSubmittedAt,last.rating._id]) } : {}) } } as const;
    });
  }
  return { reply, review, mine };
}
