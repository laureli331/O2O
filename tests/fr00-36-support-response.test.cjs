'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-36 separates support paraphrase, runtime proof and automatic auth.users side effects', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const doc = readFileSync(join(root, 'docs/fr00-36-cloudbase-support-response.md'), 'utf8');
  assert.match(plan, /\[FR00-36 工单答复记录\]\(fr00-36-cloudbase-support-response\.md\)/);
  assert.match(doc, /用户转述/);
  assert.match(doc, /Node SDK 3\.18\.7/);
  assert.match(doc, /auth\.users/);
  assert.match(doc, /单列审批/);
  assert.match(doc, /traceUser.*默认不启用|`traceUser`.*默认不启用/);
  assert.match(doc, /不读取\/打印票据/);
  assert.match(doc, /A3-03 保持 HOLD/);
});
