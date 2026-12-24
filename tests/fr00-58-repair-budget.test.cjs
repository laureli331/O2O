'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { calculate, selectionCalls } = require('../tools/fr00-58-repair-budget.cjs');
const read = (file) => readFileSync(join(__dirname, '..', file), 'utf8');

test('FR00-58 keeps conditional budget separate from historical approval', () => {
  const model = calculate();
  assert.deepEqual(model.calls, { publish: 13, apply: 15, select: 33, query: 5 });
  assert.deepEqual(model.rows.map(({ sdkCalls }) => sdkCalls), [66, 258, 58, 76]);
  assert.deepEqual(model.totals, { publish: 3, apply: 6, select: 8, query: 13, sdkCalls: 458 });
  assert.equal(model.businessDocuments, 75);
  assert.equal(model.resourceObjectsIfAllNew, 18);
  assert.equal(model.directClientOperations, 88);
  assert.equal(model.probeOperations, 20);
  assert.equal(model.cleanupDocuments, 79);
  assert.equal(model.cleanupLogicalOperations, 237);
  assert.equal(model.duplicatedProbeCleanup, 8);
  assert.equal(model.conditionalLogicalOperations, 795);
  assert.deepEqual([1, 2, 3].map(selectionCalls), [31, 33, 35]);
  assert.throws(() => selectionCalls(0), /invalid-roster/);
  assert.throws(() => selectionCalls(1.5), /invalid-roster/);
});

test('FR00-58 links the current blocked review and resource evidence', () => {
  const doc = read('docs/fr00-58-repair-approval-reconciliation.md');
  for (const term of ['禁止启动', '8548', '458', '75', '237', 'ADMINONLY', '原键', 'HOLD', '12/31', '未证', '定时任务']) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(read('docs/fr00-51-repair-approval-sheet.md'), /历史拟议方案[\s\S]*?fr00-58-repair-approval-reconciliation\.md/);
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-58[\s\S]*?fr00-58-repair-approval-reconciliation\.md/);
});
