'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

test('FR00-33 keeps runner and WeChat source tracks separately gated and non-live', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const source = readFileSync(join(root, 'docs/fr00-33-isolation-source-verification.md'), 'utf8');
  assert.match(plan, /\[FR00-33 隔离来源验证方案\]\(fr00-33-isolation-source-verification\.md\)/);
  assert.match(source, /轨道 A：指定 runner/);
  assert.match(source, /轨道 B：真实微信请求级来源/);
  assert.match(source, /两条轨道分别批准/);
  assert.match(source, /没有经核实的零增量隔离资源/);
  assert.match(source, /fr00Tx02Source33/);
  assert.match(source, /不创建或调用函数/);
  assert.match(source, /A3-03 HOLD/);
  assert.match(source, /82c1a48c-7aa6-4f10-adca-558933fde8c7/);
});
