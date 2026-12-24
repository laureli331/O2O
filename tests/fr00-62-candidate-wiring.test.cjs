'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { calculateCandidateBudget } = require('../tools/fr00-62-candidate-budget.cjs');

test('FR00-62 separates the new query route and conditional budget from historical limits', () => {
  assert.deepEqual(calculateCandidateBudget(), { routes: 4, packages: 5, denials: 7, warm: 3,
    invocations: 88, sdk: 742, expectedOperations: 1040, reserveOperations: 1046 });
  const read = (name) => readFileSync(join(__dirname, '..', name), 'utf8');
  const doc = read('docs/fr00-62-candidate-wiring.md');
  for (const term of ['fr00Tx02WriteQuery62', '禁止启动', 'HOLD', '12/31', '742', '88', '历史模型']) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-62[\s\S]*?fr00-62-candidate-wiring\.md/);
});
