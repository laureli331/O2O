const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const support = read('docs/fr00-36-cloudbase-support-response.md');
const plan = read('docs/first-release-plan-20261123.md');
const section = support.split('## FR00-44 后续关联与留存边界')[1].split('\n来源：')[0];

test('FR00-44 distinguishes historical observations from current association and identity proof', () => {
  assert.match(section, /客服确认目标小程序关联/);
  assert.match(section, /真实原生请求路由仍待验证/);
  assert.match(section, /历史只读快照/);
  assert.match(section, /不证明当前数量/);
  assert.match(section, /没有 B UUID/);
  assert.match(section, /不据此判定 B 无记录/);
});

test('FR00-44 bounds proposed calls, retention and deployment without granting permission', () => {
  assert.match(section, /B 原生调用最多 1 次、A 0 次/);
  assert.match(section, /0–1 条 `auth.users`/);
  assert.match(section, /另获清理批准/);
  assert.match(section, /先明确批准接受留存，否则停止/);
  assert.match(section, /入口隔离、确切部署对象及费用/);
  assert.match(section, /尚未授权任何操作/);
  assert.match(section, /A3-03 保持 HOLD/);
  assert.match(plan, /#### FR00-44 关联与留存范围/);
  assert.match(plan, /本条仅确认拟议范围，不授权部署或调用/);
});
