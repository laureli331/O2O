'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { calculateRepairIdentityBudget } = require('../tools/fr00-64-repair-budget.cjs');

test('FR00-64 reconciles revision writes, permissions and cleanup without authorizing calls', () => {
  const b = calculateRepairIdentityBudget();
  assert.deepEqual([b.sdk, b.documents, b.reserveDocuments, b.direct, b.probes, b.overlap,
    b.cleanup, b.reserveCleanup, b.conditional, b.reserve], [590, 68, 70, 96, 30, 12, 222, 228, 926, 932]);
  assert.deepEqual([b.extendedInvocations, b.extendedSdk, b.extendedConditional, b.extendedReserve], [88, 773, 1109, 1115]);
  const doc = readFileSync('docs/fr00-64-repair-application-identity.md', 'utf8');
  for (const n of [590, 68, 70, 926, 932, 773, 1109, 1115]) assert.ok(doc.includes(String(n)));
  assert.match(doc, /16\/24/);
  assert.match(doc, /禁止启动/);
});
