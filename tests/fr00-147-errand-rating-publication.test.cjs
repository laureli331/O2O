'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buildSync } = require('esbuild');
const { join } = require('node:path');
const source = buildSync({
  stdin: { resolveDir: join(__dirname, '..'), contents: `
    export { createErrandRatingPublication } from './packages/shared/src/application/errand-rating-publication';
    export { createAccountCursor } from './apps/cloud-functions/src/adapters/notification-inbox-cloudbase';
  ` }, bundle: true, platform: 'node', format: 'cjs', write: false,
}).outputFiles[0].text;
const loaded = { exports: {} };
new Function('require', 'module', 'exports', source)(require, loaded, loaded.exports);
const { createErrandRatingPublication, createAccountCursor } = loaded.exports;
const hash = s => createHash('sha256').update(s).digest('hex');

test('FR00-147 stable public pages bind authorized card, role and summary version', async () => {
  const codec = createAccountCursor('synthetic-test-key-32-bytes-long-000');
  const summaryId = (person, role) => 'rating_summary_' + hash(JSON.stringify(['o2o.rating.summary.v1', person, 'errand', role]));
  const ratings = Array.from({ length: 21 }, (_, i) => ({
    _id: 'rating-' + String(i).padStart(2, '0'), subjectPersonId: 'private-person', subjectRole: '客户',
    kind: 'errand', state: 'active', firstSubmittedAt: 1000, activeScoreId: 'score-' + i,
    pendingContentId: 'secret-pending', publicContentId: i === 20 ? 'score-' + i : null,
  }));
  const versions = new Map(ratings.map((r, i) => [r.activeScoreId, { _id: r.activeScoreId, ratingId: r._id,
    attitude: 1, efficiency: 2, communication: 3, reviewState: i === 20 ? '通过' : '待检',
    body: i === 20 ? 'approved' : 'secret-pending-text', imageIds: ['private-file'] }]));
  const summary = { _id: summaryId('private-person', '客户'), personId: 'private-person', kind: 'errand',
    subjectRole: '客户', count: 21, attitudeTotal: 21, efficiencyTotal: 42, communicationTotal: 63,
    sourceVersion: 7, cutoffAt: 1000 };
  let reads = 0;
  const service = createErrandRatingPublication({
    runAtomic: async work => work({}), sha256: hash, now: () => 1000,
    resolveProfile: async (_tx, ref, context, role) => context === 'reader' && ['card','other-card'].includes(ref) && ['客户','服务方'].includes(role)
      ? { personId: 'private-person', emptyCutoffAt: 1000 }
      : context === 'reader' && ref === 'empty-card' && role === '服务方' ? { personId: 'empty-person', emptyCutoffAt: 1000 } : null,
    readSummary: async (_tx, id) => id === summary._id ? summary
      : id === summaryId('private-person', '服务方') ? { ...summary, _id: id, subjectRole: '服务方' } : null,
    listRatings: async (_tx, person, role) => { reads++; return ratings.filter(r => r.subjectPersonId === person && r.subjectRole === role); },
    readVersion: async (_tx, id) => versions.get(id) ?? null,
    publicImage: async () => null,
    encode: codec.encode, decode: codec.decode,
    readReviewer: async () => null, readSafety: async () => null, readRating: async () => null,
    updateRating: async () => { throw Error('unexpected write'); }, updateVersion: async () => { throw Error('unexpected write'); },
    updateSummary: async () => { throw Error('unexpected write'); }, readReceipt: async () => null,
    createReceipt: async () => { throw Error('unexpected write'); },
    appendAudit: async () => { throw Error('unexpected write'); },
  });
  const first = await service.list('card', '客户', 'reader');
  assert.equal(first.value.items.length, 20);
  assert.equal(first.value.items[0].ratingId, 'rating-20');
  assert.equal(first.value.items[0].body, 'approved');
  assert.equal(JSON.stringify(first).includes('private-person'), false);
  assert.equal(JSON.stringify(first).includes('private-file'), false);
  assert.equal(JSON.stringify(first).includes('secret-pending'), false);
  const second = await service.list('card', '客户', 'reader', first.value.nextCursor, 8);
  assert.deepEqual(second.value.items.map(r => r.ratingId), ['rating-00']);
  assert.equal(second.value.nextCursor, undefined);
  assert.equal((await service.list('card', '客户', null)).status, 'forbidden');
  assert.equal((await service.list('card', '服务方', 'reader', first.value.nextCursor, 8)).status, 'invalid');
  assert.equal((await service.list('other-card', '客户', 'reader', first.value.nextCursor, 8)).status, 'invalid');
  assert.equal((await service.list('card', '客户', 'reader', first.value.nextCursor)).status, 'invalid');
  summary.sourceVersion++;
  assert.equal((await service.list('card', '客户', 'reader', first.value.nextCursor, 8)).status, 'version-changed');
  assert.equal((await service.list('card', '客户', 'reader', first.value.nextCursor, 9)).status, 'invalid');
  const empty = await service.list('empty-card', '服务方', 'reader');
  assert.deepEqual(empty.value.items, []);
  assert.equal(empty.value.summary.count, 0);
  assert.equal(empty.value.summary.attitudeTotal, 0);
  assert.equal(empty.value.summary.sourceVersion, 1);
  summary.personId = 'empty-person';
  summary._id = summaryId('empty-person', '服务方');
  summary.subjectRole = '服务方';
  summary.sourceVersion = 1;
  assert.equal((await service.list('empty-card', '服务方', 'reader', undefined, 1)).status, 'version-changed');
  assert.ok(reads > 0);
});
