'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
test('FR00-34 keeps offline source readiness claims and proposal gates explicit', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const artifact = readFileSync(join(root, 'docs/fr00-34-source-readiness-artifact.md'), 'utf8');
  assert.match(plan, /\[FR00-34 readiness artifact\]\(fr00-34-source-readiness-artifact\.md\)/);
  assert.match(artifact, /SDK 3\.18\.7/);
  assert.match(artifact, /不证明/);
  assert.match(artifact, /可粘贴技术询问草稿（不发送）/);
  assert.match(artifact, /最多 8/);
  assert.match(artifact, /最多 12/);
  assert.match(artifact, /30 分钟/);
  assert.match(artifact, /现金 ¥0/);
  assert.match(artifact, /不做身份明文日志/);
});
