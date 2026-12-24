'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { calculateTrustBudget } = require('../tools/fr00-60-trust-budget.cjs');

test('FR00-60 conditional probes and warm replays are separate from baseline', () => {
  assert.deepEqual(calculateTrustBudget(), { baseInvocations: 48, denials: 21, warm: 9, invocations: 78,
    warmSdk: 162, sdk: 730, expectedOperations: 1028, reserveOperations: 1034 });
});

test('FR00-60 records unresolved trust and policy boundaries', () => {
  const read = (file) => readFileSync(join(__dirname, '..', file), 'utf8');
  const doc = read('docs/fr00-60-trust-permission-review.md');
  for (const term of ['禁止启动', 'OPA', 'tcbopenapi', 'tcbgateway', 'user_id', '10 秒', 'getter', '78', '730', '1034', 'HOLD', '12/31']) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-60[\s\S]*?fr00-60-trust-permission-review\.md/);
});
