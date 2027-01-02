import { parseErrandRating, parseErrandRatingLookup } from '../contracts/errand-rating-command';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { canSubmitErrandReview, errandReviewId, errandReviewWindow, verifiedErrandPerson } from './errand-accounting';
import { readErrandTradeBinding } from './errand-trade-read';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const same = (expected: Row, actual: unknown) => row(actual) && Object.entries(expected).every(([k,v]) => JSON.stringify(actual[k]) === JSON.stringify(v));

/** Pointer guard for a separately authorized content-review transaction. No review authority is granted here. */
export function isCurrentErrandRatingContentCandidate(rating: unknown, version: unknown) {
  return row(rating) && row(version) && rating.state === 'active' && id(rating._id) && id(version._id)
    && rating.pendingContentId === version._id && rating.activeScoreId === version._id
    && version.ratingId === rating._id && (version.reviewState === '待检' || version.reviewState === '待审')
    && (version.revision === 1 || version.revision === 2);
}

export interface ErrandRatingPorts<T> extends AccountWriteControlStore<T> {
  readonly binding: Parameters<typeof readErrandTradeBinding<T>>[0];
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readPerson: (tx: T, accountId: string) => Promise<unknown>;
  readonly readQualification: (tx: T, accountId: string) => Promise<unknown>;
  readonly readReview: (tx: T, id: string) => Promise<unknown>;
  readonly updateReview: (tx: T, id: string, patch: Row) => Promise<void>;
  readonly readRating: (tx: T, id: string) => Promise<unknown>;
  readonly insertRating: (tx: T, id: string, value: Row) => Promise<void>;
  readonly updateRating: (tx: T, id: string, patch: Row) => Promise<void>;
  readonly readForEligibility: (tx: T, id: string) => Promise<unknown>;
  readonly readVersion: (tx: T, id: string) => Promise<unknown>;
  readonly insertVersion: (tx: T, id: string, value: Row) => Promise<void>;
  readonly readSummary: (tx: T, id: string) => Promise<unknown>;
  readonly writeSummary: (tx: T, id: string, value: Row, exists: boolean) => Promise<void>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, value: object) => Promise<void>;
  readonly notify: (tx: T, event: Row) => Promise<void>;
  /** Must verify purpose, author, safety metadata and file bounds. Absence denies images. */
  readonly verifyImages?: (tx: T, author: string, ids: readonly string[]) => Promise<boolean>;
}

export async function readErrandRatingEligibility<T>(p: Pick<ErrandRatingPorts<T>, 'readReview' | 'binding' | 'readPerson'>, tx: T, reviewId: string, actor: string) {
    const review = await p.readReview(tx, reviewId);
    if (!row(review) || review._id !== reviewId || !row(review.source) || review.source.type !== 'trade'
      || !id(review.source.id) || review.authorId !== actor || !positive(review.version)) return null;
    const binding = await readErrandTradeBinding(p.binding, tx, review.source.id, actor, true);
    if (!binding || binding.trade.state !== 'ended' || !positive(binding.trade.endedAt)
      || !positive(binding.trade.dueAt) || binding.trade.endedAt <= binding.trade.dueAt
      || binding.trade.openObjectionId != null) return null;
    const trade = binding.trade;
    const publisher = actor === binding.publisher;
    const direction = publisher ? 'publisher' : 'applicant';
    const authorPerson = publisher ? trade.publisherPersonId : trade.applicantPersonId;
    const subjectPerson = publisher ? trade.applicantPersonId : trade.publisherPersonId;
    const subject = publisher ? binding.applicant : binding.publisher;
    const person = verifiedErrandPerson(await p.readPerson(tx, actor), actor);
    const other = verifiedErrandPerson(await p.readPerson(tx, subject), subject);
    if (!person || !other || person.personId !== authorPerson || other.personId !== subjectPerson
      || authorPerson === subjectPerson || reviewId !== errandReviewId(review.source.id, direction, p.binding.sha256)
      || review.authorPersonId !== authorPerson || review.subjectPersonId !== subjectPerson || review.subjectId !== subject
      || review.direction !== (publisher ? '发布方评对方' : '对方评发布方') || review.kind !== 'errand'
      || review.subjectRole !== (publisher ? '服务方' : '客户') || review.experienceKey !== review.source.id
      || review.firstEligibleAt !== trade.endedAt || !positive(review.firstEligibleAt)) return null;
    return { review, person, trade, subject };
  }


export function createErrandRatingService<T>(p: ErrandRatingPorts<T>) {
  const hash = (parts: unknown) => {
    const digest = p.binding.sha256(JSON.stringify(parts));
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('ERRAND_RATING_HASH_INVALID');
    return digest;
  };
  const ratingIdFor = (eligibility: string) => 'rating_' + hash(['o2o.errand.rating.v1', eligibility]);
  const scoreIdFor = (rating: string) => 'score_' + hash(['o2o.errand.score.v1', rating, 1]);
  const reject = (requestId: string, code: string, category: 'forbidden' | 'business-rejected' | 'version-conflict' = 'business-rejected') =>
    ({ status: 'rejected', requestId, error: { requestId, code, category } } as const);

  async function edit(tx: T, actor: string, envelope: { requestId: string; objectId: string },
    command: Exclude<NonNullable<ReturnType<typeof parseErrandRating>>, { kind: 'eligibility' }> | null,
    lookupKey: string | undefined, lookup: boolean) {
    const key = command?.operationKey ?? lookupKey;
    if (!key) return undefined;
    const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, envelope.objectId]),
      operation: 'public.rating.edit', operationKey: key }, p.binding.sha256);
    if (!claim.ok) throw Error('ERRAND_RATING_KEY_INVALID');
    const rating = await p.readRating(tx, envelope.objectId);
    const bound = row(rating) && id(rating.eligibilityId) ? await eligibility(tx, rating.eligibilityId, actor) : null;
    if (!row(rating) || rating._id !== envelope.objectId || !bound
      || ratingIdFor(String(rating.eligibilityId)) !== envelope.objectId
      || bound.review.ratingId !== envelope.objectId || rating.subjectPersonId !== bound.review.subjectPersonId
      || rating.kind !== 'errand' || rating.subjectRole !== bound.review.subjectRole
      || !same(rating, await p.readForEligibility(tx, String(rating.eligibilityId))))
      return lookup ? { status: 'unknown', requestId: envelope.requestId } as const
        : reject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
    const rid = envelope.objectId;
    const sid = 'score_' + hash(['o2o.errand.score.v1', rid, 2]);
    const prior = await p.readReceipt(tx, claim.documentId);
    if (prior !== null) {
      const version = await p.readVersion(tx, sid);
      if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== actor || prior.objectId !== rid
        || prior.operation !== 'rating.edit' || !id(prior.requestId) || !id(prior.digest) || !row(prior.value)
        || !positive(prior.value.version) || prior.value.version < 2 || prior.value.scoreVersionId !== sid || prior.value.editCount !== 1
        || typeof prior.value.reviewState !== 'string' || !['待检', '无图文', '清空'].includes(prior.value.reviewState)
        || !row(version) || version._id !== sid || version.ratingId !== rid || version.revision !== 2
        || rating.activeScoreId !== sid || rating.editCount !== 1)
        return reject(envelope.requestId, 'RESULT_NOT_VISIBLE', 'forbidden');
      if (command && prior.digest !== hash([command.expectedVersion, command.rating]))
        return reject(envelope.requestId, 'OPERATION_KEY_CONFLICT');
      const original = { status: 'succeeded', requestId: prior.requestId,
        value: { version: prior.value.version, scoreVersionId: sid, editCount: 1, reviewState: prior.value.reviewState } } as const;
      return lookup ? { status: 'succeeded', requestId: envelope.requestId, value: { original } } as const : original;
    }
    if (lookup) return { status: 'unknown', requestId: envelope.requestId } as const;
    if (!command) return undefined;
    if (!evaluateAccountQualification(actor, await p.readQualification(tx, actor)).qualified)
      return reject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
    if (rating.version !== command.expectedVersion) return reject(envelope.requestId, 'VERSION_CONFLICT', 'version-conflict');
    const at = p.binding.nowMilliseconds();
    if (rating.state !== 'active' || bound.review.state !== 'active' || !positive(rating.firstSubmittedAt)
      || rating.editUntil !== rating.firstSubmittedAt + errandReviewWindow || !positive(at)
      || at < rating.firstSubmittedAt || at >= Number(rating.editUntil))
      return reject(envelope.requestId, 'EDIT_WINDOW_CLOSED');
    if (rating.editCount !== 0) return reject(envelope.requestId, 'EDIT_ALREADY_USED');
    if (!positive(rating.version) || !Number.isSafeInteger(Number(rating.version) + 1) || rating.activeScoreId !== 'score_' + hash(['o2o.errand.score.v1', rid, 1]))
      throw Error('ERRAND_RATING_SOURCE_INVALID');
    const oldVersion = await p.readVersion(tx, String(rating.activeScoreId));
    const validScore = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;
    if (!row(oldVersion) || oldVersion._id !== rating.activeScoreId || oldVersion.ratingId !== rid || oldVersion.revision !== 1
      || !validScore(oldVersion.attitude) || !validScore(oldVersion.efficiency) || !validScore(oldVersion.communication))
      throw Error('ERRAND_RATING_SOURCE_INVALID');
    if (rating.pendingContentId != null && !isCurrentErrandRatingContentCandidate(rating, oldVersion))
      throw Error('ERRAND_RATING_CONTENT_INVALID');
    if (rating.publicContentId != null) {
      const published = await p.readVersion(tx, String(rating.publicContentId));
      if (rating.publicContentId !== oldVersion._id || !row(published) || published.ratingId !== rid || published.reviewState !== '通过')
        throw Error('ERRAND_RATING_CONTENT_INVALID');
    }
    if (command.rating.imageIds.length && (!p.verifyImages || !await p.verifyImages(tx, actor, command.rating.imageIds)))
      return reject(envelope.requestId, 'RATING_IMAGES_UNVERIFIED');
    const summaryId = 'rating_summary_' + hash(['o2o.rating.summary.v1', bound.review.subjectPersonId, 'errand', bound.review.subjectRole]);
    const old = await p.readSummary(tx, summaryId);
    if (!row(old) || old._id !== summaryId || old.personId !== bound.review.subjectPersonId || old.kind !== 'errand'
      || old.subjectRole !== bound.review.subjectRole || !positive(old.count) || !positive(old.version)
      || !positive(old.sourceVersion) || !positive(old.createdAt)
      || !['attitudeTotal','efficiencyTotal','communicationTotal'].every(k => positive(old[k])
        && Number(old[k]) >= Number(old.count) && Number(old[k]) <= Number(old.count) * 5))
      throw Error('ERRAND_RATING_SUMMARY_INVALID');
    const hasContent = !!command.rating.body || command.rating.imageIds.length > 0;
    const reviewState = hasContent ? '待检' : rating.publicContentId != null || rating.pendingContentId != null ? '清空' : '无图文';
    const version = { _id: sid, createdAt: at, updatedAt: at, version: 1, ratingId: rid, revision: 2,
      attitude: command.rating.attitude, efficiency: command.rating.efficiency, communication: command.rating.communication,
      ...(command.rating.body === undefined ? {} : { body: command.rating.body }),
      ...(command.rating.imageIds.length ? { imageIds: command.rating.imageIds } : {}), submittedAt: at, reviewState };
    const patch = { activeScoreId: sid, version: Number(rating.version) + 1, editCount: 1, updatedAt: at,
      pendingContentId: hasContent ? sid : null, ...(hasContent ? {} : { publicContentId: null }) };
    const summary = { createdAt: old.createdAt, personId: old.personId, kind: old.kind, subjectRole: old.subjectRole,
      count: old.count, updatedAt: at, version: Number(old.version) + 1, sourceVersion: Number(old.sourceVersion) + 1,
      cutoffAt: at, attitudeTotal: Number(old.attitudeTotal) - oldVersion.attitude + command.rating.attitude,
      efficiencyTotal: Number(old.efficiencyTotal) - oldVersion.efficiency + command.rating.efficiency,
      communicationTotal: Number(old.communicationTotal) - oldVersion.communication + command.rating.communication };
    if (![summary.version, summary.sourceVersion, summary.attitudeTotal, summary.efficiencyTotal, summary.communicationTotal]
      .every(Number.isSafeInteger) || ![summary.attitudeTotal, summary.efficiencyTotal, summary.communicationTotal]
      .every(v => v >= Number(old.count) && v <= Number(old.count) * 5)) throw Error('ERRAND_RATING_SUMMARY_INVALID');
    const value = { version: Number(rating.version) + 1, scoreVersionId: sid, editCount: 1, reviewState };
    const receipt = { _id: claim.documentId, accountId: actor, objectId: rid, operation: 'rating.edit',
      requestId: envelope.requestId, digest: hash([command.expectedVersion, command.rating]), value };
    await claimAccountWriteControl(tx, actor, p);
    await p.insertVersion(tx, sid, version);
    await p.updateRating(tx, rid, patch);
    await p.writeSummary(tx, summaryId, summary, true);
    await p.createReceipt(tx, claim.documentId, receipt);
    await p.notify(tx, { _id: 'rating_notice_' + hash([rid, 'edited']), type: 'rating-edited',
      ratingId: rid, recipientId: bound.subject, createdAt: at, state: 'pending' });
    if (!same(patch, await p.readRating(tx, rid)) || !same(version, await p.readVersion(tx, sid))
      || !same(summary, await p.readSummary(tx, summaryId)) || !same(receipt, await p.readReceipt(tx, claim.documentId)))
      throw Error('ERRAND_RATING_UNCONFIRMED');
    return { status: 'succeeded', requestId: envelope.requestId, value } as const;
  }

  const eligibility = (tx: T, reviewId: string, actor: string) => readErrandRatingEligibility(p, tx, reviewId, actor);

  async function execute(input: unknown, mode: 'eligibility' | 'submit' | 'edit' | 'lookup') {
    const command = mode === 'lookup' ? null : parseErrandRating(input, mode === 'edit' ? 'edit' : 'submit');
    const query = mode === 'lookup' ? parseErrandRatingLookup(input) : null;
    const envelope = command ?? query;
    if (!envelope || (mode !== 'lookup' && command?.kind !== mode)) return undefined;
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      if (!actor) return reject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
      if (command?.kind === 'eligibility') {
        const trade = await p.binding.readTrade(tx, command.objectId);
        if (!row(trade) || trade._id !== command.objectId || (trade.publisherAccountId !== actor && trade.applicantAccountId !== actor))
          return reject(envelope.requestId, 'EXPERIENCE_NOT_VISIBLE', 'forbidden');
        const direction = trade.publisherAccountId === actor ? 'publisher' : 'applicant';
        const reviewId = errandReviewId(command.objectId, direction, p.binding.sha256);
        const bound = await eligibility(tx, reviewId, actor);
        if (!bound) return { status: 'succeeded', requestId: envelope.requestId, value: { allowed: false } } as const;
        const { review, person } = bound;
        const rating = await p.readForEligibility(tx, reviewId);
        if (rating !== null && (!row(rating) || rating.eligibilityId !== reviewId || !id(rating._id) || rating.subjectPersonId !== review.subjectPersonId))
          throw Error('ERRAND_RATING_SOURCE_INVALID');
        const qualified = evaluateAccountQualification(actor, await p.readQualification(tx, actor)).qualified;
        const allowed = qualified && rating === null && canSubmitErrandReview(review, actor, person, p.binding.nowMilliseconds());
        return { status: 'succeeded', requestId: envelope.requestId, value: { eligibilityId: reviewId, version: review.version,
          allowed, firstEligibleAt: review.firstEligibleAt, expiresAt: review.expiresAt,
          ...(row(rating) && id(rating._id) ? { ratingId: rating._id } : {}) } } as const;
      }
      if (mode === 'edit' || query?.payload.originalOperation === 'edit') {
        return edit(tx, actor, envelope, command?.kind === 'edit' ? command : null,
          query?.payload.originalOperationKey, mode === 'lookup');
      }
      const key = command?.kind === 'submit' ? command.operationKey : query?.payload.originalOperationKey;
      if (!key) return undefined;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, envelope.objectId]),
        operation: 'public.rating.submit', operationKey: key }, p.binding.sha256);
      if (!claim.ok) throw Error('ERRAND_RATING_KEY_INVALID');
      const bound = await eligibility(tx, envelope.objectId, actor);
      const prior = await p.readReceipt(tx, claim.documentId);
      if (!bound) return mode === 'lookup' ? { status: 'unknown', requestId: envelope.requestId } as const
        : reject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== actor || prior.objectId !== envelope.objectId
          || prior.operation !== 'rating.submit' || !id(prior.requestId) || !row(prior.value) || !id(prior.digest))
          return reject(envelope.requestId, 'RESULT_NOT_VISIBLE', 'forbidden');
        const v = prior.value;
        const rid = ratingIdFor(envelope.objectId), sid = scoreIdFor(rid);
        const rating = await p.readRating(tx, rid), version = await p.readVersion(tx, sid);
        if (v.ratingId !== rid || v.scoreVersionId !== sid || v.version !== 1 || !positive(v.editUntil)
          || typeof v.reviewState !== 'string' || !['无图文','待检'].includes(v.reviewState) || !row(rating)
          || rating._id !== rid || bound.review.ratingId !== rid || rating.eligibilityId !== envelope.objectId
          || rating.subjectPersonId !== bound.review.subjectPersonId || rating.eligibilityId !== envelope.objectId
          || rating.firstSubmittedAt !== v.editUntil - errandReviewWindow || !row(version) || version.ratingId !== rid
          || version._id !== sid || version.revision !== 1) return reject(envelope.requestId, 'RESULT_NOT_VISIBLE', 'forbidden');
        if (command?.kind === 'submit' && prior.digest !== hash([command.expectedVersion, command.rating]))
          return reject(envelope.requestId, 'OPERATION_KEY_CONFLICT');
        const value = { ratingId: rid, version: 1, scoreVersionId: sid, reviewState: v.reviewState, editUntil: v.editUntil };
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return mode === 'lookup' ? { status: 'succeeded', requestId: envelope.requestId, value: { original } } as const : original;
      }
      if (mode === 'lookup') return { status: 'unknown', requestId: envelope.requestId } as const;
      if (command?.kind !== 'submit') return undefined;
      const { review, person } = bound;
      if (!evaluateAccountQualification(actor, await p.readQualification(tx, actor)).qualified)
        return reject(envelope.requestId, 'ACCESS_DENIED', 'forbidden');
      const rid = ratingIdFor(envelope.objectId), sid = scoreIdFor(rid);
      if (await p.readForEligibility(tx, envelope.objectId) !== null || review.ratingId != null)
        return reject(envelope.requestId, 'RATING_ALREADY_EXISTS');
      if (review.version !== command.expectedVersion) return reject(envelope.requestId, 'VERSION_CONFLICT', 'version-conflict');
      const at = p.binding.nowMilliseconds();
      if (!canSubmitErrandReview(review, actor, person, at)) return reject(envelope.requestId, 'RATING_NOT_ALLOWED');
      if (command.rating.imageIds.length && (!p.verifyImages || !await p.verifyImages(tx, actor, command.rating.imageIds)))
        return reject(envelope.requestId, 'RATING_IMAGES_UNVERIFIED');
      if (!Number.isSafeInteger(at + errandReviewWindow) || !Number.isSafeInteger(Number(review.version) + 1)) throw Error('ERRAND_RATING_TIME_INVALID');
      const reviewState = command.rating.body || command.rating.imageIds.length ? '待检' : '无图文';
      const editUntil = at + errandReviewWindow;
      const rating = { _id: rid, createdAt: at, updatedAt: at, version: 1, eligibilityId: envelope.objectId,
        subjectPersonId: review.subjectPersonId, kind: 'errand', subjectRole: review.subjectRole,
        activeScoreId: sid, editCount: 0, firstSubmittedAt: at, editUntil, state: 'active',
        ...(reviewState === '待检' ? { pendingContentId: sid } : {}) };
      const version = { _id: sid, createdAt: at, updatedAt: at, version: 1, ratingId: rid, revision: 1,
        attitude: command.rating.attitude, efficiency: command.rating.efficiency, communication: command.rating.communication,
        ...(command.rating.body === undefined ? {} : { body: command.rating.body }),
        ...(command.rating.imageIds.length ? { imageIds: command.rating.imageIds } : {}), submittedAt: at, reviewState };
      const summaryId = 'rating_summary_' + hash(['o2o.rating.summary.v1', review.subjectPersonId, 'errand', review.subjectRole]);
      const old = await p.readSummary(tx, summaryId);
      if (old !== null && (!row(old) || old._id !== summaryId || old.personId !== review.subjectPersonId || old.kind !== 'errand'
        || old.subjectRole !== review.subjectRole || !positive(old.count) || !positive(old.version) || !positive(old.sourceVersion)
        || !positive(old.createdAt) || !['attitudeTotal','efficiencyTotal','communicationTotal'].every(k => positive(old[k])
          && Number(old[k]) >= Number(old.count) && Number(old[k]) <= Number(old.count) * 5)))
        throw Error('ERRAND_RATING_SUMMARY_INVALID');
      const previous = row(old) ? old : {};
      const summary = { _id: summaryId, createdAt: previous.createdAt ?? at, updatedAt: at,
        version: Number(previous.version ?? 0) + 1, personId: review.subjectPersonId, kind: 'errand', subjectRole: review.subjectRole,
        count: Number(previous.count ?? 0) + 1, attitudeTotal: Number(previous.attitudeTotal ?? 0) + command.rating.attitude,
        efficiencyTotal: Number(previous.efficiencyTotal ?? 0) + command.rating.efficiency,
        communicationTotal: Number(previous.communicationTotal ?? 0) + command.rating.communication,
        cutoffAt: at, sourceVersion: Number(previous.sourceVersion ?? 0) + 1 };
      if (![summary.version, summary.count, summary.attitudeTotal, summary.efficiencyTotal, summary.communicationTotal, summary.sourceVersion]
        .every(Number.isSafeInteger)) throw Error('ERRAND_RATING_SUMMARY_INVALID');
      await claimAccountWriteControl(tx, actor, p);
      await p.insertRating(tx, rid, rating);
      await p.insertVersion(tx, sid, version);
      await p.updateReview(tx, envelope.objectId, { ratingId: rid, version: Number(review.version) + 1, updatedAt: at });
      await p.writeSummary(tx, summaryId, summary, old !== null);
      const value = { ratingId: rid, version: 1, scoreVersionId: sid, reviewState, editUntil };
      const receipt = { _id: claim.documentId, accountId: actor, objectId: envelope.objectId, operation: 'rating.submit',
        requestId: envelope.requestId, digest: hash([command.expectedVersion, command.rating]), value };
      await p.createReceipt(tx, claim.documentId, receipt);
      await p.notify(tx, { _id: 'rating_notice_' + hash([rid, 'submitted']), type: 'rating-submitted',
        ratingId: rid, recipientId: bound.subject, createdAt: at, state: 'pending' });
      if (!same(rating, await p.readRating(tx, rid)) || !same(rating, await p.readForEligibility(tx, envelope.objectId))
        || !same(version, await p.readVersion(tx, sid))
        || !same(summary, await p.readSummary(tx, summaryId)) || !same(receipt, await p.readReceipt(tx, claim.documentId))
        || !same({ ratingId: rid, version: Number(review.version) + 1 }, await p.readReview(tx, envelope.objectId)))
        throw Error('ERRAND_RATING_UNCONFIRMED');
      return { status: 'succeeded', requestId: envelope.requestId, value } as const;
    });
  }
  return execute;
}
