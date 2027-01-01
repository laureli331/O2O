'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-37 separates account association, environment login and real route evidence', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const draft = readFileSync(join(root, 'docs/fr00-37-source-probe-approval-draft.md'), 'utf8');
  assert.match(plan, /\[FR00-37 审批草案\]\(fr00-37-source-probe-approval-draft\.md\)/);
  assert.match(draft, /用户此前确认该主账号关联/);
  assert.match(draft, /不等同于环境独立关联或真机路由/);
  assert.match(draft, /没有获授权的 A\/B 测试身份/);
  assert.match(draft, /auth\.users/);
  assert.match(draft, /只清本轮指定临时函数/);
  assert.match(draft, /2026-12-31/);
});

test('FR00-37 keeps outbound user authorization separate from verified mini-program invocation', () => {
  const draft = readFileSync(join(__dirname, '../docs/fr00-37-source-probe-approval-draft.md'), 'utf8');
  assert.match(draft, /5\.0\.1-beta\.2 → 4\.2\.2 → ~3\.11\.3/);
  assert.match(draft, /缺票据不回退管理员凭证/);
  assert.match(draft, /提取并转发只解决出站用户授权，不能据此生成「平台认证的本次小程序直调」事实/);
  assert.match(draft, /仅把 beta\.2 列为本地选型候选/);
  assert.match(draft, /原现场重叠验收保留/);
  assert.match(draft, /保留小程序原生直调放行门槛/);
  assert.match(draft, /现有严格入口两种都拒绝且零事务/);
  assert.match(draft, /正式采用、依赖选型与云端验收单独批准/);
  assert.match(draft, /B-1 和 A3-03 HOLD、FR01 不放行/);
});

test('FR00-37 keeps the confirmed origin requirement across the release plan and handoff', () => {
  for (const file of ['fr00-37-source-probe-approval-draft.md', 'fr00-dispatch-handoff.md', 'first-release-plan-20261123.md']) {
    const doc = readFileSync(join(__dirname, '../docs', file), 'utf8');
    const decision = doc.split('\n').find(line => line.includes('用户已确认保留小程序原生直调要求'));
    assert.ok(decision, file);
    assert.match(decision, /写入与原键查回/, file);
    assert.match(decision, /仅凭有效用户票据不得放行/, file);
    assert.match(decision, /原现场重叠验收保留/, file);
    assert.match(decision, /B-1、A3-03 继续 HOLD，FR01 暂不放行/, file);
  }
});
