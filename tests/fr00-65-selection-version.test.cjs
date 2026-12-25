'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { calculateSelectionVersionBudget } = require('../tools/fr00-65-selection-version-budget.cjs');

test('FR00-65 reconciles the extra transactional read without granting cloud authority', () => {
  const b = calculateSelectionVersionBudget();
  assert.deepEqual(b, { baseExtra: 8, warmExtra: 3, sdk: 598, conditional: 934, reserve: 940,
    invocations: 88, extendedSdk: 784, extendedConditional: 1120, extendedReserve: 1126 });
  const doc = readFileSync('docs/fr00-65-selection-application-version.md', 'utf8');
  for (const text of ['applicationVersion', 'applicationRevisionId', '598', '934/940', '1120/1126', '禁止启动', 'HOLD']) {
    assert.ok(doc.includes(text), text);
  }
  assert.match(readFileSync('docs/first-release-plan-20261123.md', 'utf8'), /FR00-65[\s\S]*?fr00-65-selection-application-version\.md/);
});
