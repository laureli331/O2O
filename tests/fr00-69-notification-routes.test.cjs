'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { buildSync } = require('esbuild');
const { calculateNotificationRouteBudget } = require('../tools/fr00-69-notification-route-budget.cjs');
const compiled = buildSync({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './packages/shared/src/contracts/notification-route-result.ts';
  export * from './packages/shared/src/contracts/result.ts';
` }, bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const compiledModule = { exports: {} };
new Function('module', 'exports', 'require', compiled)(compiledModule, compiledModule.exports, require);
const { formatNotificationOutcome, resolveNotificationRoute, parseCommandResult } = compiledModule.exports;

test('FR00-69 projects public responses and rejects mismatched outcomes', () => {
  assert.equal(resolveNotificationRoute('notification', 'list'), 'list');
  assert.equal(resolveNotificationRoute('operation', 'getResult'), 'result');
  assert.equal(resolveNotificationRoute('other', 'read'), null);
  const row = { noticeId: 'n', version: 1, summary: '摘要', template: 'selected', generatedAt: 10, recipientId: 'private' };
  const result = formatNotificationOutcome('list', { kind: 'listed', items: [row], unreadCount: 1 }, 'list-id');
  assert.equal(parseCommandResult(result).ok, true);
  assert.equal(Object.hasOwn(result.value.items[0], 'recipientId'), false);
  assert.deepEqual(formatNotificationOutcome('list', { kind: 'read', requestId: 'r', readAt: 11, version: 2 }, 'list-id'),
    { status: 'unknown', requestId: 'list-id' });
  const rejected = formatNotificationOutcome('result', { kind: 'forbidden' }, 'query-id');
  assert.equal(rejected.error.requestId, rejected.requestId);
  assert.equal(parseCommandResult(rejected).ok, true);
});

test('FR00-69 counts verified original-result reads and records release limits', () => {
  const b = calculateNotificationRouteBudget();
  assert.deepEqual(b, { list: 14, selectionRead: 11, withdrawalRead: 17, selectionResult: 6, withdrawalResult: 12,
    invocations: 5, sdk: 60, receipts: 2, cleanup: 6, totalInvocations: 98, totalSdk: 896,
    conditional: 1250, reserve: 1256 });
  assert.equal(b.sdk, b.list + b.selectionRead + b.withdrawalRead + b.selectionResult + b.withdrawalResult);
  const doc = readFileSync('docs/fr00-69-notification-routes.md', 'utf8');
  const plan = readFileSync('docs/first-release-plan-20261123.md', 'utf8');
  assert.match(doc, /01\.08/);
  assert.match(doc, /A3-03 保持 HOLD/);
  assert.match(plan, /fr00-69-notification-routes\.md/);
});
