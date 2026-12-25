'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { calculateApiGatewayBudget } = require('../tools/fr00-70-api-gateway-budget.cjs');
const { calculateNotificationRouteBudget } = require('../tools/fr00-69-notification-route-budget.cjs');

test('FR00-70 preserves the FR00-69 SDK scenario and limits its scope', () => {
  const previous = calculateNotificationRouteBudget();
  assert.deepEqual(calculateApiGatewayBudget(), { addedPackages: 1, addedSdk: 0,
    invocations: previous.totalInvocations, sdk: previous.totalSdk, conditional: previous.conditional, reserve: previous.reserve });
  const doc = readFileSync('docs/fr00-70-api-gateway.md', 'utf8');
  const plan = readFileSync('docs/first-release-plan-20261123.md', 'utf8');
  assert.match(doc, /HTTP 接收 POST JSON/);
  assert.match(doc, /实际生产网关/);
  assert.match(doc, /A3-03 保持 HOLD/);
  assert.match(plan, /fr00-70-api-gateway\.md/);
});
