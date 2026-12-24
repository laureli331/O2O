'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-41 keeps a one-call B proposal gated on route isolation and auth side effects', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const doc = readFileSync(join(root, 'docs/fr00-41-two-stage-source-gates.md'), 'utf8');
  assert.match(plan, /\[FR00-41 两阶段建议\]\(fr00-41-two-stage-source-gates\.md\)/);
  assert.match(doc, /至多 B 一次/);
  assert.match(doc, /A 不调用/);
  assert.match(doc, /不能证明基线、B 对应行和新增量可安全识别/);
  assert.match(doc, /不会扩大环境级 OPA、公开 HTTP 或触发器访问/);
  assert.match(doc, /隔离粒度不成立.*不上线该临时入口/);
  assert.match(doc, /阶段二：可信逐请求身份与负例（独立后续审批）/);
  assert.match(doc, /不解除 A3-03 HOLD/);
});

test('FR00-45 conditional authorization remains stopped at both evidence gates', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const doc = readFileSync(join(root, 'docs/fr00-41-two-stage-source-gates.md'), 'utf8');
  const update = doc.split('## FR00-45 条件授权与当前停止点')[1].split('## 边界')[0];
  assert.match(plan, /#### FR00-45 条件授权与停止点/);
  assert.match(update, /B 原生调用最多 1 次，A 不调用/);
  assert.match(update, /现有记录不删除/);
  assert.match(update, /入口门尚未通过/);
  assert.match(update, /handler 内校验不能阻止前置登录/);
  assert.match(update, /费用门尚未通过/);
  assert.match(update, /现金 ¥0/);
  assert.match(update, /无新增清理对象/);
  assert.match(update, /A3-03 保持 HOLD/);
});
