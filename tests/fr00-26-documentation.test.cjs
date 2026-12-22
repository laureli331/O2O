'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
test('FR00-26 documentation separates local evidence from official mapping and ACL gaps', () => {
  const root = join(__dirname, '..');
  const plan = readFileSync(join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const mapping = readFileSync(join(root, 'docs/sp08-tx-bi-source-mapping-20261111.md'), 'utf8');
  assert.match(plan, /#### FR00-25 TX02/);
  assert.match(plan, /#### FR00-26 维修与跑腿写入口本地组合候选/);
  assert.match(plan, /直接客户端 ACL 均未有正式映射或部署核验/);
  assert.match(mapping, /### FR00-26 写入映射证据与缺口/);
  assert.match(mapping, /真实 PGDoc 唯一约束/);
  assert.match(mapping, /直接客户端拒绝证据均缺失/);
  assert.match(mapping, /A3-03 继续 HOLD，FR01 不放行/);
});
