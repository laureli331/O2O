'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { calculateWithdrawalBudget } = require('../tools/fr00-66-withdrawal-budget.cjs');

test('FR00-66 reconciles withdrawal, original-key lookup and conditional cleanup', () => {
  assert.deepEqual(calculateWithdrawalBudget(), { withdraw: 16, query: 4, documents: 3, cleanup: 9,
    baseSdk: 618, conditional: 963, reserve: 969, invocations: 90, extendedSdk: 804,
    extendedConditional: 1149, extendedReserve: 1155, withReapplySdk: 825, withReapplyConditional: 1179 });
  const doc = readFileSync('docs/fr00-66-repair-application-withdrawal.md', 'utf8');
  for (const text of ['application.withdraw', '16', '41', '49', '963/969', '1149/1155', '禁止启动', 'HOLD']) {
    assert.ok(doc.includes(text), text);
  }
  assert.match(readFileSync('docs/first-release-plan-20261123.md', 'utf8'), /FR00-66[\s\S]*?fr00-66-repair-application-withdrawal\.md/);
});
