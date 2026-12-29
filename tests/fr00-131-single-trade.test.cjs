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

const readDoc = name => readFileSync(join(__dirname, '..', 'docs', name), 'utf8');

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

test('FR00-132 the visible inventory leaves approval 03 blocked at the binding check', () => {
  const name = 'fr00-132-repair-single-trade-binding.md';
  const doc = readDoc(name);
  const approval = readDoc('fr00-117-repair-single-trade-approval.md').split('\n').find(line => line.startsWith('| 03 '));
  assert.ok(approval.includes(`[FR00-132](${name})`));
  assert.match(approval, /第一步实际绑定待证.*第 03 项缺证停发.*执行另批/);
  assert.match(doc, /第一步缺证停发.*未找到可定位的维修双宿主及受限接收端绑定/);
  const functions = doc.split('\n').find(line => line.startsWith('- [云函数]'));
  assert.match(functions, /共 8 条，每页 20 条，1 页/);
  assert.equal(new Set(functions.match(/`(?:sp09|e03)\w+`/g)).size, 8);
  assert.match(doc, /未显示已部署服务.*域名管理及路由管理表均显示「暂无数据」。外部宿主和平台内部入口未核验/);
  assert.match(doc, /已批准试跑云操作 0 次.*工单发送和推送均为 0/);
  assert.match(doc, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
});

test('FR00-132 the original ticket has one unsent paragraph with the locked versions and billing questions', () => {
  const doc = readDoc('fr00-132-repair-single-trade-binding.md');
  assert.match(doc, /原工单 202612290245 追问稿[\s\S]*拟由用户本人提交，归档时尚未发送/);
  const paragraphs = doc.split('\n').filter(line => line.startsWith('> '));
  assert.equal(paragraphs.length, 1);
  const [draft] = paragraphs;
  assert.ok(draft.includes(`Node SDK ${sdk.version}、数据库包 ${require('@cloudbase/database/package.json').version}`));
  assert.match(draft, /每次受理.*停流.*独立预扣.*计费版本.*持久保存受理凭据.*撤权.*不能绕过/);
  assert.match(draft, /原请求.*另计.*单价.*隐式重试.*5 分钟段.*后台活动/);
  assert.match(draft, /北京时间截止点.*pkg-vdoufyqt.*可抵扣余额.*已计未抵扣.*未计量待结.*按量状态.*新增现金上限.*重复计数或扣减/);
});

test('FR00-132 the relayed reply leaves the full draft and approval 03 unresolved', () => {
  const doc = readDoc('fr00-132-repair-single-trade-binding.md');
  const approval = readDoc('fr00-117-repair-single-trade-approval.md').split('\n').find(line => line.startsWith('| 03 '));
  assert.match(approval, /简版问题回复.*完整追问稿提交情况未核实.*第 03 项缺证停发/);
  const reply = doc.split('## 用户转述的简版问题回复')[1].split('## 与现有维修规则核对')[0];
  assert.match(reply, /简版问题与上方完整追问稿有别.*未核实完整提交原文/);
  assert.match(reply, /共用一个 HTTP 网关.*同一个云函数入口.*不拦截重复提交.*维修单号为幂等键.*唯一索引.*事务中做条件更新.*第二次提交会被拒绝/);
  assert.match(reply, /只影响后续新请求.*不能中止已通过鉴权且正在执行的请求.*撤权不能防止重复提交/);
  assert.match(reply, /RequestId 和时间.*保留 7 天.*CLS 按 requestId.*断网.*拿不到 RequestId.*固定业务请求号.*确认记录状态/);
  const review = doc.split('## 与现有维修规则核对')[1];
  assert.match(review, /仅以维修单号去重会误拦后续合法改价确认/);
  assert.match(review, /确认人、费用对象、操作和原操作键.*原键同内容返回原结果.*原键改内容拒绝/);
  assert.match(review, /原请求号及原操作键只读查回.*仍为未知.*不能推定未受理或重发/);
  assert.match(review, /未核实现场部署、实际绑定、日志开通或留存.*预算上界仍待证/);
});
