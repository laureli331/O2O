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
  assert.match(source, /只排除名称冲突/);
  assert.match(source, /fr00Tx02Source33/);
  assert.match(source, /不创建或调用函数/);
  assert.match(source, /0 次运行、¥0/);
  assert.match(source, /管理 API、定时器和数据库触发器可绕过客户端访问控制/);
  assert.match(source, /live 剩余时间证据/);
  assert.match(source, /A3-03 HOLD/);
  assert.match(source, /82c1a48c-7aa6-4f10-adca-558933fde8c7/);
  assert.match(source, /cloud1-d2gjahlq39bf141c7/);
  assert.match(source, /不能证明目标 PG 管理元数据所属环境与当前小程序运行时绑定/);
});
