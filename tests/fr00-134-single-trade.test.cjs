'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { model, singleTradeProjection } = require('../tools/fr00-99-repair-budget.cjs');

const readDoc = name => readFileSync(join(__dirname, '..', 'docs', name), 'utf8');
const filename = 'fr00-134-repair-entry-approval.md';
const doc = readDoc(filename);

test('FR00-134 the approval links preserve the stop and separate evidence from execution', () => {
  for (const name of ['fr00-117-repair-single-trade-approval.md', 'fr00-133-repair-fee-confirmation.md',
    'first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(readDoc(name).includes(`[FR00-134](${filename})`), name);
  }
  assert.match(doc, /第 03 项.*缺证停发。已批准试跑云操作 0 次，点数待批，新增现金批准额 ¥0/);
  assert.match(doc, /确认本单或询证均不授予执行权限/);
  assert.deepEqual([...doc.matchAll(/^\| (\d\d) \|/gm)].map(match => match[1]),
    ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.match(doc, /最终 SDK 受理.*受理、停流、撤权和独立状态变更必须同序/);
  assert.match(doc, /丢响应已结且能独立核实才允许已批 R 查回.*保持 `unknown`/);
  assert.match(doc, /4 写6读计数桩.*双端同一确认均为本地用例.*不得追加第二次 A/);
  assert.match(doc, /仅限已批且本批新建对象.*恰好 25 键/);
  assert.match(doc, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
});

test('FR00-134 the gateway, management and incident scenarios retain all original reserves', () => {
  const base = projection();
  const limit = model(true);
  const { entries, points } = singleTradeProjection();
  assert.deepEqual([base.sdk, base.pgSegments, limit.api, limit.estimate], [288, 10, 3184, 193]);
  assert.equal((points.execution + points.invocation + points.storage + points.egress + points.logs).toFixed(5),
    '32.24480');
  assert.equal(base.api + allowance, 1616);
  assert.equal((base.points + allowance / 100).toFixed(5), '190.90480');
  const controls = 1 + 20 + 3 + 2 + 1 + 4;
  const management = 2 * 2 * (5 + 4);
  const gateway = entries * (0.003 + 1024 / 1e9 * 800);
  const rejected = 0.003 + 0.05 + (points.execution + points.invocation) / entries +
    1024 / 1e9 * (800 + 350 + 7 * 11.5);
  const ordinary = allowance + controls + entries + management;
  const scenarios = [
    [allowance + controls, 0, 0, 0, true],
    [allowance + controls, entries, gateway, 0, true],
    [ordinary, entries, gateway, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected + points.storage, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected + 2 * points.storage, 0, false],
    [ordinary + base.sdk, entries, gateway, 0, false],
    [ordinary + 2 * base.sdk, entries, gateway, 0, false],
    [ordinary, entries, gateway, 1, false],
  ];
  const rows = doc.split('## 费用复算')[1].split('\n').filter(line => /^\| .+ \| \d+ \| \d+\.\d+ \|/.test(line));
  assert.equal(rows.length, scenarios.length);
  for (const [index, [api, otherRequests, otherPoints, extraPgSegments, allowed]] of scenarios.entries()) {
    const total = base.points + api / 100 + otherPoints + extraPgSegments * 14.25;
    const result = allowed ? `余 ${(limit.estimate - total).toFixed(5)}` : '超限';
    const expected = `| ${base.api + api + otherRequests} | ${total.toFixed(5)} | ${result} |`;
    assert.ok(rows[index].includes(expected), `${rows[index]} expected ${expected}`);
    // fits prices every request at the ordinary API rate. Check non-API counts separately.
    assert.equal(base.api + api + otherRequests <= limit.api &&
      fits({ requests: api, otherPoints, extraPgSegments, miniProgramCalls: 0, cash: 0, retries: 0 }), allowed);
  }
  const extra = { requests: ordinary, otherPoints: gateway, extraPgSegments: 0, miniProgramCalls: 0 };
  assert.equal(fits({ ...extra, cash: 0, retries: 1 }), false);
  assert.equal(fits({ ...extra, cash: 0.01, retries: 0 }), false);
  assert.equal(fits({ ...extra, otherPoints: NaN, cash: 0, retries: 0 }), false);
  const fixed = base.points - base.api / 100;
  assert.ok(doc.includes((fixed + (base.api + allowance) * 0.005).toFixed(5)));
  assert.ok(doc.includes((fixed + (base.api + ordinary + base.sdk) * 0.005 + gateway).toFixed(5)));
});
