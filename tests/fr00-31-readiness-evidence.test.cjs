'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
test('FR00-31 records offline readiness limits without live authorization claims', () => {
  const plan = readFileSync(join(__dirname, '..', 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.match(plan, /#### FR00-31 A3-03 本地启动 readiness rehearsal/);
  assert.match(plan, /18\/18/);
  assert.match(plan, /waiting-for-source/);
  assert.match(plan, /readyToDispatch=false/);
  assert.match(plan, /未证明真实 TLS\/JWKS 传输/);
  assert.match(plan, /2026-12-31 检查点仍有效/);
  assert.match(plan, /\[bridge fixture\]\(\.\.\/\.\.\/O2O-sp08-a3-03-tls-prep\/tools\/sp08-a3-03-github-oidc-smoke\/local-operator-bridge\.test\.cjs\)/);
  assert.match(plan, /#### FR00-32 本地调用身份快照验证/);
  assert.match(plan, /74 项通过/);
  assert.match(plan, /不证明真实 invocation source 可验证/);
});
