'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { calculate } = require('../tools/fr00-59-repair-budget.cjs');
const { requireRawRoster } = require('../tools/fr00-59-isolation-guards.cjs');
const { planSyntheticCleanup } = require('../tools/fr00-59-cleanup-plan.cjs');

test('FR00-59 counts separated routes, success-only documents and conservative reserve', () => {
  const m = calculate();
  assert.deepEqual(m.rows.map(({ sdk }) => sdk), [80, 296, 95, 97]);
  assert.equal(m.invocations, 48);
  assert.equal(m.totals.sdk, 568);
  assert.equal(m.businessDocuments, 62);
  assert.equal(m.reserveDocuments, 64);
  assert.equal(m.cleanup, 198);
  assert.equal(m.reserveCleanup, 204);
  assert.equal(m.conditionalOperations, 866);
  assert.equal(m.reserveOperations, 872);
});

test('FR00-59 counts raw roster entries without filtering invalid or duplicate IDs', () => {
  requireRawRoster(['a', 'b'], false);
  requireRawRoster(['a'], true);
  for (const ids of [undefined, ['a', 'a'], ['a', ''], ['a', 'b', ''], [null]]) {
    assert.throws(() => requireRawRoster(ids, false), /ISOLATED_ROSTER_LIMIT/);
  }
  assert.throws(() => requireRawRoster(['a', 'b'], true), /ISOLATED_ROSTER_LIMIT/);
});

test('FR00-59 cleanup freezes on unknown, existing, outside or excess records', () => {
  const receipt = { runId: 'r', collection: 'test', id: 'new', confirmed: true };
  const options = { runId: 'r', terminal: 'confirmed', baseline: new Set(['test/old']),
    allowedCollections: new Set(['test']), receipts: [receipt], maxDocuments: 1, verifyCurrent: () => 'owned' };
  assert.deepEqual(planSyntheticCleanup(options), { eligible: ['test/new'], retained: [], frozen: false });
  assert.equal(planSyntheticCleanup({ ...options, terminal: 'unknown', receipts: [] }).frozen, true);
  for (const change of [{ terminal: 'unknown' }, { maxDocuments: 0 }, { verifyCurrent: () => 'unknown' },
    { verifyCurrent: () => { throw Error('unavailable'); } },
    { receipts: [{ ...receipt, id: 'old' }] }, { receipts: [{ ...receipt, collection: 'other' }] },
    { receipts: [{ ...receipt, runId: 'other' }] }, { receipts: [receipt, receipt], maxDocuments: 2 }]) {
    const result = planSyntheticCleanup({ ...options, ...change });
    assert.equal(result.frozen, true);
    assert.deepEqual(result.eligible, []);
  }
});

test('FR00-59 records local scope and remaining approval gates', () => {
  const read = (file) => readFileSync(join(__dirname, '..', file), 'utf8');
  const doc = read('docs/fr00-59-isolated-repair-acceptance.md');
  for (const term of ['禁止启动', '48', '568', '62', '64', '866', '872', 'HOLD', '12/31', 'OPA']) assert.ok(doc.includes(term), term);
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-59[\s\S]*?fr00-59-isolated-repair-acceptance\.md/);
});
