'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-38 treats device role as distinct from test identity evidence', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const evidence = readFileSync(join(root, 'docs/fr00-38-device-account-evidence.md'), 'utf8');
  assert.match(plan, /\[FR00-38 记录\]\(fr00-38-device-account-evidence\.md\)/);
  assert.match(evidence, /OPPO 设备拥有最高权限/);
  assert.match(evidence, /华为备用机为非管理员/);
  assert.match(evidence, /两台设备均做过真机调试/);
  assert.match(evidence, /尚不清楚调试是否指向目标 EnvID/);
  assert.match(evidence, /无同一链路的云端 RequestId/);
  assert.match(evidence, /describeEnvRegistry.*TCR/);
  assert.match(evidence, /后续问题草稿（不发送）/);
  assert.match(evidence, /auth\.users/);
});
