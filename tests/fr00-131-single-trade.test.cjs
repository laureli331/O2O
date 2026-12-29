'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const sdk = require('@cloudbase/node-sdk');
const { Db } = require('@cloudbase/database');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { model } = require('../tools/fr00-99-repair-budget.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { guardedAnchor, window, head, evidence } = require('./helpers/fr00-128-worker.cjs');

test('FR00-131 the raw SDK reaches the offline requester independently of either local host guard', async t => {
  assert.equal(sdk.version, '3.18.7');
  assert.equal(require('@cloudbase/database/package.json').version, '1.4.3');
  const databases = ['A', 'B'].map(() => sdk.init({ env: 'synthetic', retries: 0, keepalive: false }).database());
  const send = t.mock.method(Db.reqClass.prototype, 'send', async action => {
    if (action === 'database.startTransaction') return { transactionId: 'synthetic-session' };
    assert.equal(action, 'database.commitTransaction');
    return { requestId: 'synthetic-commit' };
  });
  for (const db of databases) {
    const tx = await db.startTransaction();
    await tx.commit();
  }
  assert.deepEqual(send.mock.calls.map(call => call.arguments), [
    ['database.startTransaction'], ['database.commitTransaction', { transactionId: 'synthetic-session' }],
    ['database.startTransaction'], ['database.commitTransaction', { transactionId: 'synthetic-session' }],
  ]);
});

test('FR00-131 a guarded read in the dual-host fixture touches two independent records', () => {
  const local = controlledAnchor();
  const recovery = controlledAnchor();
  for (const anchor of [local, recovery]) {
    assert.equal(anchor.advance(null, 'synthetic-digest'), true);
    anchor.publish(head, evidence);
  }
  const guarded = guardedAnchor(local, recovery, 'synthetic-host', 'none');
  assert.equal(guarded.read(window).hash, 'synthetic-digest');
  assert.equal(local.counts.guarded, 1);
  assert.equal(recovery.counts.guarded, 1);
});

test('FR00-131 approval 03 stays blocked and an extra charge per SDK exceeds the original ceiling', () => {
  const readDoc = name => readFileSync(join(__dirname, '..', 'docs', name), 'utf8');
  const name = 'fr00-131-repair-single-trade-receiver-evidence.md';
  const doc = readDoc(name);
  const approval = readDoc('fr00-117-repair-single-trade-approval.md').split('\n').find(line => line.startsWith('| 03 '));
  assert.ok(approval.includes(`[FR00-131](${name})`));
  assert.match(approval, /用户已选 A.*缺证停发.*执行另批/);
  const base = projection();
  const limit = model(true);
  assert.ok(doc.includes(`${base.sdk} SDK、${base.pgSegments} PG 段、${limit.api} 次总请求、${limit.estimate} 点、现金 ¥${limit.approvedCashYuan}、零重试`));
  const charges = { miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  const conditions = 1 + 20 + 3 + 2 + 1 + 4;
  for (const [extra, allowed] of [[0, true], [conditions, true], [base.sdk, false], [conditions + base.sdk, false]]) {
    const requests = allowance + extra;
    const points = (base.points + requests / 100).toFixed(5);
    assert.ok(doc.includes(`| ${base.api + requests} | ${points} |`));
    assert.equal(fits({ ...charges, requests }), allowed);
  }
  const requests = allowance + conditions;
  assert.equal(fits({ ...charges, requests: requests + 178 }), true);
  assert.equal(fits({ ...charges, requests: requests + 179 }), false);
  assert.equal(fits({ ...charges, requests, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...charges, requests, cash: 0.01 }), false);
  assert.equal(fits({ ...charges, requests, retries: 1 }), false);
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
});
