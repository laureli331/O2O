'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-39 records historical isolated calls without assigning them to device A', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const evidence = readFileSync(join(root, 'docs/fr00-39-historical-device-call-linkage.md'), 'utf8');
  assert.match(plan, /\[FR00-39 记录\]\(fr00-39-historical-device-call-linkage\.md\)/);
  assert.match(evidence, /sp09WithdrawalEnvelopeCheck/);
  assert.match(evidence, /o2o-f09-pg-test-d2fdhy2c3aaa4c3a/);
  assert.match(evidence, /20\/20/);
  assert.match(evidence, /不能证明调用者是 A（华为）/);
  assert.match(evidence, /没有读取\/输出日志正文、用户字段或凭据/);
});
