'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { model, singleTradeProjection } = require('../tools/fr00-99-repair-budget.cjs');

test('FR00-112 charges the setup transaction and preserves the original single-trade ceilings', () => {
  const projection = singleTradeProjection();
  const capacity = model(true);
  const sum = group => Object.values(group).reduce((total, value) => total + value, 0);
  assert.deepEqual(projection.resources, capacity.resources);
  assert.deepEqual([projection.entries, projection.sdk, projection.buckets, projection.approvedCashYuan], [10, 608, 9, 0]);
  assert.deepEqual([projection.fixtureRows, projection.setup.fixture, projection.rows], [20, 42, 628]);
  assert.deepEqual(projection.cleanup, { management: 179, pages: 224, ownership: 628, deletion: 628, verify: 628 });
  assert.deepEqual([sum(projection.setup), projection.sdk + projection.entries, sum(projection.cleanup), projection.api],
    [221, 618, 2287, 3126]);
  assert.equal(sum(projection.points).toFixed(5), '191.75480');
  assert.equal(projection.estimate, 192);
  assert.deepEqual([sum(capacity.setup), sum(capacity.cleanup), capacity.api, capacity.estimate], [243, 2323, 3184, 193]);
  assert.ok(42 <= capacity.setup.fixture && 148 <= capacity.sdk && 132 <= capacity.sdk);
  assert.ok(107 <= 128 && 23 <= 128 && 7 <= 16);
  assert.equal(866838 - 577 * 1425 - capacity.estimate * 100, 25313);
});

test('FR00-112 records qualification scope, operation counts and unresolved approval gates', () => {
  const read = file => readFileSync(join(__dirname, '../docs', file), 'utf8');
  const file = 'fr00-112-repair-single-trade-qualification.md';
  const detail = read(file);
  for (const phrase of ['107', '12', '6', '23', '148', '132', '101 分', '42', '221', '618', '2287',
    '3126', '191.75480', '192 点', '193 点', '253.13', '新增现金批准额 ¥0', '实际费用上限未证',
    '隔离试跑继续阻塞', 'FR00/SP08 未通过', 'FR01 未放行', 'OPPO B 挂起', 'A3-03 保持 HOLD', '12/31 检查点不变']) {
    assert.ok(detail.includes(phrase), phrase);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(read(name).includes('[FR00-112](' + file + ')'));
  }
});
