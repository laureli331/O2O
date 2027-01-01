const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('成长计划记录区分用户报告、控制台证据和待核额度', () => {
  const record = fs.readFileSync(path.join(__dirname, '../docs/cloudbase-growth-plan-20270101.md'), 'utf8');
  const ledger = fs.readFileSync(path.join(__dirname, '../docs/external-evidence.md'), 'utf8');
  assert.match(ledger, /cloudbase-growth-plan-20270101\.md/);
  assert.match(record, /用户报告/);
  assert.match(record, /到账、绑定账号、有效期和适用范围仍待核实/);
  assert.match(record, /未取得 AI 赠送余额凭据/);
  assert.match(record, /不改变首发范围、FR00 试跑审批、费用硬停、A3-03 HOLD/);
});
