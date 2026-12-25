'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { calculateInboxBudget } = require('../tools/fr00-68-inbox-budget.cjs');

test('FR00-68 conditional budget separates list, read and original-key recovery', () => {
  const b = calculateInboxBudget();
  assert.deepEqual(b, { list: 14, selectionRead: 11, withdrawalRead: 17, recovery: 4,
    invocations: 5, sdk: 50, receipts: 2, cleanup: 6, totalInvocations: 98, totalSdk: 886,
    conditional: 1240, reserve: 1246 });
  assert.equal(b.sdk, b.list + b.selectionRead + b.withdrawalRead + 2 * b.recovery);
  assert.equal(b.cleanup, 3 * b.receipts);
});

test('FR00-68 records scan limits and release boundaries', () => {
  const doc = readFileSync('docs/fr00-68-notification-inbox.md', 'utf8');
  const plan = readFileSync('docs/first-release-plan-20261123.md', 'utf8');
  assert.match(plan, /#### FR00-68/);
  assert.match(plan, /fr00-68-notification-inbox\.md/);
  assert.match(doc, /扫描上限/);
  assert.match(doc, /签名/);
  assert.match(doc, /A3-03 保持 HOLD/);
});
