'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const { buildSync } = require('esbuild');
const bundle = buildSync({ stdin: { resolveDir: join(__dirname, '..'), contents: `
  export * from './packages/shared/src/contracts/repair-request-publication.ts';
  export * from './packages/shared/src/contracts/idempotency.ts';
  export * from './apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts';
  export * from './apps/cloud-functions/src/adapters/cloudbase-add-result.ts';
` }, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0];
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { parseRepairRequestPublicationCommand, createIdempotencyDocumentId,
  createCloudBasePrivateAddressBookTransactionRunner, requireSingleDocumentAddReceipt } = loaded.exports;
const hash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const command = { protocolVersion: 1, requestId: 'r1', objectId: 'd1', operationKey: 'k1',
  operation: 'repair.publish', payload: { title: '维修服务', description: '请检查设备', business: 'repair',
    repairCategory: '家电', community: '幸福社区', landmark: '东门', imageAssetIds: ['asset-a'],
    privateDetailAddress: '合成地址', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T16:00' } };

// Independent synthetic contract. No production collection mapping or runtime binding.
function fixture() {
  let committed = new Map();
  let failAt;
  const read = (key) => committed.get(key);
  function publish(input, identity = { accountId: 'publisher', verified: true }, reviewState = 'approved') {
    const parsed = parseRepairRequestPublicationCommand(input);
    if (!parsed.ok || !identity.verified || identity.accountId !== 'publisher') throw Error('forbidden');
    const plan = parsed.value;
    const { objectId, operation, operationKey } = plan.command;
    const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([identity.accountId, objectId]), operation, operationKey }, hash);
    if (!claim.ok) throw Error('invalid-key');
    const digest = hash(JSON.stringify([objectId, plan.publicText, plan.command.payload.repairCategory,
      plan.imageAssetIds, plan.privateDetailAddress ?? null, plan.serviceTime]));
    const staged = new Map(committed);
    const prior = staged.get('receipt/' + claim.documentId);
    if (prior) {
      if (prior.digest !== digest || prior.accountId !== identity.accountId) throw Error('payload-mismatch');
      return prior.result;
    }
    // Exact synthetic directory and media facts, supplied by the trusted fixture.
    const communityId = new Map([['幸福社区', 'community-1']]).get(plan.publicText.community);
    const categoryId = new Map([['家电', 'category-1']]).get(plan.command.payload.repairCategory);
    const approvedAssets = new Set(['asset-a']);
    if (!communityId || !categoryId || plan.imageAssetIds.some((id) => !approvedAssets.has(id))) throw Error('unverified-reference');
    const revisionId = 'rev-' + hash(JSON.stringify([objectId, 1]));
    const add = (key, value) => {
      if (key === failAt || staged.has(key)) throw Error('write-failed');
      staged.set(key, value);
    };
    add('demand/' + objectId, { _id: objectId, publisherId: identity.accountId, communityId,
      activeRevisionId: revisionId, currentRoundId: 'round-' + objectId, state: 'open', version: 1 });
    add('revision/' + revisionId, { _id: revisionId, demandId: objectId, revision: 1, timeVersion: 1, priceVersion: 1,
      title: plan.publicText.title, description: plan.publicText.description, communityId, categoryId,
      landmark: plan.publicText.landmark, imageIds: [...plan.imageAssetIds], reviewState,
      startAt: Date.parse(plan.serviceTime.startDateTime + ':00+08:00'),
      dueAt: Date.parse(plan.serviceTime.endDateTime + ':00+08:00') });
    if (plan.privateDetailAddress) add('private/' + revisionId, { _id: revisionId, revisionId, serviceAddress: plan.privateDetailAddress });
    add('round/' + objectId, { _id: 'round-' + objectId, demandId: objectId, revisionId, roundNo: 1 });
    const result = { demandId: objectId, revisionId };
    add('receipt/' + claim.documentId, { accountId: identity.accountId, digest, result });
    committed = staged;
    return result;
  }
  function detail(id) {
    const demand = read('demand/' + id);
    const revision = demand && read('revision/' + demand.activeRevisionId);
    if (!revision || revision.demandId !== id || revision._id !== demand.activeRevisionId) throw Error('invalid-revision');
    if (revision.reviewState !== 'approved') throw Error('not-public');
    const { title, description, communityId, categoryId, landmark, imageIds } = revision;
    return { title, description, communityId, categoryId, landmark, imageIds };
  }
  return { publish, detail, read, snapshot: () => new Map(committed), fail: (key) => { failAt = key; },
    seedLegacy: (key, value) => { committed.set(key, value); } };
}

test('FR00-55 atomic revision, private link, public projection and original replay', () => {
  const f = fixture();
  const result = f.publish(command);
  assert.equal(f.read('demand/d1').activeRevisionId, result.revisionId);
  assert.equal(f.read('private/' + result.revisionId).revisionId, result.revisionId);
  assert.equal(f.read('private/' + result.revisionId)._id, result.revisionId);
  const revision = f.read('revision/' + result.revisionId);
  assert.equal(revision.timeVersion, 1);
  assert.equal(revision.priceVersion, 1);
  assert.equal(revision.startAt, Date.parse('2026-12-21T16:00:00+08:00'));
  assert.equal(revision.dueAt, Date.parse('2026-12-22T16:00:00+08:00'));
  const detail = f.detail('d1');
  assert.deepEqual(detail, { title: '维修服务', description: '请检查设备', communityId: 'community-1',
    categoryId: 'category-1', landmark: '东门', imageIds: ['asset-a'] });
  assert.equal(Object.hasOwn(detail, 'serviceAddress'), false);
  const before = f.snapshot();
  assert.deepEqual(f.publish({ ...command, requestId: 'r2' }), result);
  assert.throws(() => f.publish({ ...command, payload: { ...command.payload, title: '改动' } }), /payload-mismatch/);
  assert.deepEqual(f.snapshot(), before);
});

test('FR00-55 does not expose unapproved content', () => {
  const f = fixture();
  f.publish(command, { accountId: 'publisher', verified: true }, 'pending');
  assert.throws(() => f.detail('d1'), /not-public/);
});

test('FR00-55 rejects untrusted references and rolls back each failed write', () => {
  for (const payload of [{ community: '未知社区' }, { repairCategory: '未知分类' }, { imageAssetIds: ['unapproved'] }]) {
    const f = fixture();
    assert.throws(() => f.publish({ ...command, payload: { ...command.payload, ...payload } }), /unverified-reference/);
    assert.equal(f.snapshot().size, 0);
  }
  const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify(['publisher', 'd1']), operation: 'repair.publish', operationKey: 'k1' }, hash);
  for (const key of ['demand/d1', 'revision/rev-' + hash(JSON.stringify(['d1', 1])),
    'private/rev-' + hash(JSON.stringify(['d1', 1])), 'round/d1', 'receipt/' + claim.documentId]) {
    const f = fixture();
    f.fail(key);
    assert.throws(() => f.publish(command), /write-failed/);
    assert.equal(f.snapshot().size, 0);
  }
});

test('FR00-55 rejects unversioned or mismatched legacy records without migration', () => {
  const f = fixture();
  f.seedLegacy('demand/old', { _id: 'old', title: '旧数据' });
  assert.throws(() => f.detail('old'), /invalid-revision/);
  f.seedLegacy('demand/old', { _id: 'old', activeRevisionId: 'other-revision' });
  f.seedLegacy('revision/other-revision', { _id: 'other-revision', demandId: 'different', title: '其他需求' });
  assert.throws(() => f.detail('old'), /invalid-revision/);
});

test('FR00-55 SDK-shaped transaction runner rolls back unconfirmed revision writes', async () => {
  const committed = new Map();
  let aborts = 0;
  const database = { startTransaction: async () => {
    const staged = new Map(committed);
    let commited = false;
    let aborted = false;
    return {
      getTransactionId: () => 'synthetic-transaction',
      get commited() { return commited; }, get aborted() { return aborted; },
      collection: (name) => ({ add: async (row) => {
        staged.set(name + '/' + row._id, row);
        return { id: name === 'revision' ? 'wrong' : row._id, inserted: 1, ok: 1 };
      } }),
      commit: async () => { for (const [key, row] of staged) committed.set(key, row); commited = true; return { code: 0 }; },
      rollback: async () => { aborted = true; aborts++; return { code: 0 }; },
    };
  } };
  const run = createCloudBasePrivateAddressBookTransactionRunner(database);
  await assert.rejects(run(async (tx) => {
    for (const name of ['demand', 'revision']) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(name).add({ _id: 'synthetic' }), 'transaction');
      if (receipt.documentId !== 'synthetic') throw Error('unconfirmed');
    }
  }), /unconfirmed/);
  assert.equal(aborts, 1);
  assert.equal(committed.size, 0);
});
