'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { calculateWithdrawalNoticeBudget } = require('../tools/fr00-67-withdrawal-notice-budget.cjs');
const { readFileSync } = require('node:fs');

test('FR00-67 conditional notice budget distinguishes consume, event lookup and owner lookup', () => {
  const b = calculateWithdrawalNoticeBudget();
  assert.deepEqual(b, { consume: 12, eventQuery: 9, ownerRead: 11, noticeDocuments: 1, cleanup: 3,
    invocations: 93, sdk: 836, conditional: 1184, reserve: 1190 });
  assert.equal(b.sdk, 804 + b.consume + b.eventQuery + b.ownerRead);
  assert.equal(b.cleanup, b.noticeDocuments * 3);
});

test('FR00-67 records separate recovery, ownership and release boundaries', () => {
  const doc = readFileSync('docs/fr00-67-repair-withdrawal-notice.md', 'utf8');
  const plan = readFileSync('docs/first-release-plan-20261123.md', 'utf8');
  assert.match(plan, /#### FR00-67/);
  assert.match(plan, /fr00-67-repair-withdrawal-notice\.md/);
  assert.match(doc, /原事件 ID/);
  assert.match(doc, /本人通知读取/);
  assert.match(doc, /A3-03 保持 HOLD/);
  assert.match(doc, /禁止启动|另行批准/);
});
