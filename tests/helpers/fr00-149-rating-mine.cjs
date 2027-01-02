'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// Clone a complete, already selected and ended transaction, including both
// identities' eligibility and submitted ratings. Re-derive all bound keys.
module.exports = function prepareMinePages({
  f, config, repair, termsCollection, ratings, scores, reviews, replies, newTrade: trade,
  eligibility, loaded, mine, invocation, provider, other, clock, getClock, setClock,
}) {
  const c = config.collections;
  const originalRatings = eligibility.map(r => f.read(ratings, f.read(reviews, r._id).ratingId));
  assert.ok(originalRatings.every(Boolean));
  const sourceRows = [
    ['sp08_selection_trades', trade._id], [c.demands, trade.objectId],
    [repair.collections.rounds, trade.roundId], [c.applications, trade.applicationId],
    [repair.collections.applicationRevisions, trade.applicationRevisionId],
    [c.applicationPrivate, trade.applicationRevisionId], [termsCollection, trade.termsId],
    ...eligibility.map(r => [reviews, r._id]),
    ...originalRatings.flatMap(r => [[ratings, r._id], [scores, r.activeScoreId]]),
  ].map(([collection, id]) => {
    const value = f.read(collection, id);
    assert.ok(value, 'missing source ' + collection + '/' + id);
    return [collection, id, structuredClone(value)];
  });
  const revision = f.read(repair.collections.applicationRevisions, trade.applicationRevisionId);
  const ratingByReview = new Map(eligibility.map((r, i) => [r._id, originalRatings[i]]));
  return async function verifyMinePages() {
    const mappings = [];
    for (let i = 0; i < 22; i++) {
      const submittedAt = clock + 1 + Math.floor(i / 3);
      const demandId = '149-demand-' + i;
      const roundId = 'errand_round_v1_' + hash(['o2o.errand.round.v1', demandId, trade.round]);
      const appId = 'errand_app_v1_' + hash(['o2o.errand.application.v1', roundId, trade.applicantAccountId]);
      const revId = n => 'errand_app_rev_v1_' + hash(['o2o.errand.application-revision.v1', appId, n]);
      const map = new Map([
        [trade._id, '149-trade-' + i], [trade.objectId, demandId], [trade.roundId, roundId],
        [trade.applicationId, appId], [trade.applicationRevisionId, revId(revision.revision)],
        [trade.termsId, '149-terms-' + i],
      ]);
      if (revision.previousRevisionId) map.set(revision.previousRevisionId, revId(revision.revision - 1));
      for (const r of eligibility) {
        const direction = r.authorId === trade.publisherAccountId ? 'publisher' : 'applicant';
        const reviewId = loaded.errandReviewId('149-trade-' + i, direction,
          value => createHash('sha256').update(value).digest('hex'));
        const ratingId = 'rating_' + hash(['o2o.errand.rating.v1', reviewId]);
        const original = ratingByReview.get(r._id);
        const scoreId = 'score_' + hash(['o2o.errand.score.v1', ratingId, 1]);
        map.set(r._id, reviewId);
        map.set(original._id, ratingId);
        map.set(original.activeScoreId, scoreId);
      }
      function replace(value) {
        if (typeof value === 'string') {
          if (map.has(value)) return map.get(value);
          // The terminal round stores an immutable JSON demand snapshot.
          if (value.startsWith('{')) {
            try { return JSON.stringify(replace(JSON.parse(value))); } catch { return value; }
          }
          return value;
        }
        if (Array.isArray(value)) return value.map(replace);
        if (value && typeof value === 'object')
          return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v)]));
        return value;
      }
      for (const [collection, oldId, value] of sourceRows) {
        const next = replace(value);
        assert.ok(map.has(oldId), 'unmapped ' + collection + '/' + oldId);
        if (collection === ratings) {
          const replyId = 'rating_reply_' + hash(['o2o.errand.reply.v1', next._id, 1]);
          next.createdAt = next.firstSubmittedAt = submittedAt;
          next.editUntil = next.firstSubmittedAt + 604800000;
          next.updatedAt = submittedAt + (i % 2 === 0 ? 3 : 2);
          next.version = i % 2 === 0 ? 3 : 2;
          next.pendingContentId = i % 3 === 2 ? next.activeScoreId : null;
          next.publicContentId = i % 3 === 0 ? next.activeScoreId : null;
          next.pendingReplyId = i % 2 === 0 ? null : replyId;
        }
        if (collection === scores) {
          next.createdAt = next.submittedAt = submittedAt;
          next.updatedAt = submittedAt + (i % 3 === 2 ? 0 : 1);
          next.body = '合成评价图文';
          delete next.imageIds;
          next.reviewState = i % 3 === 0 ? '通过' : i % 3 === 1 ? '拒绝' : '待检';
          next.version = i % 3 === 2 ? 1 : 2;
          if (i % 3 !== 2) {
            next.reviewReason = '作者专用-' + i;
            next.reviewedAt = submittedAt + 1;
          }
        }
        f.seed(collection, map.get(oldId), next);
      }
      for (const r of eligibility) {
        const ratingId = map.get(ratingByReview.get(r._id)._id);
        const replyId = 'rating_reply_' + hash(['o2o.errand.reply.v1', ratingId, 1]);
        const at = submittedAt + 2;
        f.seed(replies, replyId, { ratingId, authorId: r.subjectId, revision: 1, body: '合成回应',
          state: i % 2 === 0 ? '拒绝' : '待检', version: i % 2 === 0 ? 2 : 1,
          createdAt: at, submittedAt: at, updatedAt: at + (i % 2 === 0 ? 1 : 0),
          ...(i % 2 === 0 ? { reason: '回应专用-' + i, reviewedAt: at + 1 } : {}) });
      }
      mappings.push(map);
    }
    const previousClock = getClock();
    setClock(Math.max(previousClock, clock + 20));
    try {
      const offset = f.calls.length;
      for (const [caller, side] of [[invocation, '发出'], [invocation, '收到'], [provider, '发出'], [provider, '收到']]) {
        const first = await mine(side, caller);
        assert.equal(first.status, 'succeeded', JSON.stringify(first));
        assert.equal(first.value.items.length, 20);
        assert.ok(first.value.nextCursor);
        assert.deepEqual(await mine(side, caller), first);
        const second = await mine(side, caller, first.value.nextCursor);
        assert.equal(second.status, 'succeeded', JSON.stringify(second));
        assert.equal(second.value.items.length, 3);
        assert.equal(second.value.nextCursor, undefined);
        assert.deepEqual(await mine(side, caller, first.value.nextCursor), second);
        const items = [...first.value.items, ...second.value.items];
        assert.equal(new Set(items.map(x => x.ratingId)).size, 23);
        const original = eligibility.find(r => side === '发出'
          ? r.authorId === (caller === invocation ? trade.publisherAccountId : trade.applicantAccountId)
          : r.subjectId === (caller === invocation ? trade.publisherAccountId : trade.applicantAccountId));
        const originalId = f.read(reviews, original._id).ratingId;
        const expected = [originalId, ...mappings.map(m => m.get(originalId))].map(id => f.read(ratings, id))
          .sort((a, b) => b.firstSubmittedAt - a.firstSubmittedAt || (a._id < b._id ? 1 : -1)).map(r => r._id);
        assert.deepEqual(items.map(x => x.ratingId), expected);
        for (const item of items.filter(x => x.ratingId !== originalId)) {
          const index = mappings.findIndex(m => [...m.values()].includes(item.ratingId));
          if (side === '发出') {
            assert.equal(item.reviewState, ['通过', '拒绝', '待检'][index % 3]);
            assert.equal(item.reason, index % 3 === 1 ? '作者专用-' + index : undefined);
            assert.equal(item.replyState, undefined);
          } else {
            assert.equal(item.reviewState, index % 3 === 0 ? '通过' : '无图文');
            assert.equal(item.replyState, index % 2 === 0 ? '拒绝' : '待检');
            assert.equal(item.reason, index % 2 === 0 ? '回应专用-' + index : undefined);
          }
          assert.deepEqual(Object.keys(item).sort(), ['ratingId','version','kind','role','attitude','efficiency',
            'communication','reviewState','editCount','editUntil',
            ...(item.replyState ? ['replyState'] : []), ...(item.reason ? ['reason'] : [])].sort());
        }
        const opposite = side === '发出' ? '收到' : '发出';
        const otherCaller = caller === invocation ? provider : invocation;
        for (const result of [await mine(opposite, caller, first.value.nextCursor),
          await mine(side, otherCaller, first.value.nextCursor), await mine(side, caller, first.value.nextCursor + 'x')])
          assert.equal(result.error.code, 'CURSOR_INVALID');
      }
      assert.deepEqual((await mine('发出', other)).value.items, []);
      // An invalid source binding must be excluded before pagination.
      const withheld = mappings.slice(0, 3).map(m => f.read('sp08_selection_trades', m.get(trade._id)));
      for (const row of withheld) f.seed('sp08_selection_trades', row._id, { ...row, state: 'cancelled' });
      try {
        const exact = await mine('发出', invocation);
        assert.equal(exact.value.items.length, 20);
        assert.equal(exact.value.nextCursor, undefined);
        f.seed('sp08_selection_trades', withheld[0]._id, withheld[0]);
        const over = await mine('收到', provider);
        assert.equal(over.value.items.length, 20);
        assert.ok(over.value.nextCursor);
        const final = await mine('收到', provider, over.value.nextCursor);
        assert.equal(final.value.items.length, 1);
        assert.equal(final.value.nextCursor, undefined);
      } finally {
        for (const row of withheld) f.seed('sp08_selection_trades', row._id, row);
      }
      assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
    } finally {
      setClock(previousClock);
    }
  };
};
