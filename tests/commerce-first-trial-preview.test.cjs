const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const M = require('../previews/assets/banner-model.js');

function pending() {
  const record = M.create('draft');
  M.submit(record, { ...record.form, days: 14 });
  record.position = 1;
  return record;
}

test('all nine approved trial amounts leave the standard schedule intact', () => {
  assert.deepEqual(M.periods.map(days => M.positions.map((_, i) => M.firstPrice(i, days))), [
    [7900, 5900, 3900], [14300, 11000, 7100], [23900, 18600, 11900],
  ]);
  assert.equal(M.price(1, 14), 12900);
});

test('the launch trial quote is held through uncertain payment and keeps the original amount', () => {
  const initial = pending(), pool = [];
  assert.equal(M.firstAvailable(initial, initial, pool), true);
  M.approve(initial, undefined, pool, M.NOW, true);
  assert.equal(M.amount(initial), 11000);
  const next = pending();
  assert.equal(M.firstAvailable(next, initial, pool), false);
  M.pay(initial, 'unknown');
  assert.throws(() => M.pay(initial, 'success'));
  assert.equal(M.firstAvailable(next, initial, pool), false);
  M.queryPayment(initial, 'success');
  assert.throws(() => M.queryPayment(initial, 'success'));
  assert.equal(M.amount(initial), 11000);
  M.advance(initial, pool, initial.start);
  M.cancel(initial, true, initial.start + M.DAY);
  M.queryRefund(initial, 'success');
  assert.equal(M.firstAvailable(next, initial, []), false);
});

test('an unpaid expiry releases the offer and only a confirmed full service failure restores a paid offer', () => {
  const initial = pending(), pool = [], next = pending();
  M.approve(initial, undefined, pool, M.NOW, true);
  M.advance(initial, pool, initial.reservedUntil);
  assert.equal(M.firstAvailable(next, initial, pool), true);
  M.approve(initial, undefined, pool, M.NOW, true);
  M.pay(initial, 'success');
  M.platformRefund(initial);
  M.syncReservation(initial, pool);
  assert.equal(initial.refund.cents, 11000);
  assert.equal(M.firstAvailable(next, initial, pool), false);
  M.queryRefund(initial, 'unknown');
  assert.equal(M.firstAvailable(next, initial, pool), false);
  M.queryRefund(initial, 'success');
  assert.equal(M.firstAvailable(next, initial, pool), true);
});

test('preview markup quotes before draft submission and only enables discovery submission for active members', () => {
  const v23 = readFileSync(path.join(__dirname, '../previews/v23.html'), 'utf8');
  assert.match(v23, /基础主页长期免费/);
  assert.match(v23, /免费预览。发布到发现页需开通经营版/);
  assert.match(v23, /if\(!hasMembership\(\)\)\{membership\(true\);return;\}/);
  assert.match(v23, /付款结果正在核对，草稿已保存。请勿重复付款/);
});
