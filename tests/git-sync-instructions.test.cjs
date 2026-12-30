const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Git 提交规则要求同步当前分支并核对远端', () => {
  const instructions = fs.readFileSync(path.join(__dirname, '../AGENTS.md'), 'utf8');
  assert.match(instructions, /每次创建 Git commit 后，必须同步推送到 GitHub 上当前分支/);
  assert.match(instructions, /核对远端提交与本地一致/);
  assert.match(instructions, /禁止强制推送/);
  assert.match(instructions, /未提交的其他改动不自动纳入提交/);
});
