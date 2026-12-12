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
  assert.equal(M.create('empty').form.days, 7);
  const existing = M.create('live');
  assert.equal(M.prepareNext(existing).form.days, existing.form.days);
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
  assert.match(v23, /草稿、预览免费。发布到发现页需经营版/);
  assert.match(v23, /if\(!hasMembership\(\)\)\{membership\(true\);return;\}/);
  assert.match(v23, /付款还在确认[\s\S]*?草稿已保存[\s\S]*?请勿重复付款/);
  assert.match(v23, /data-action="membership-open">开通发布/);
  assert.match(v23, /id="membership-demo-tools"[\s\S]*?<div class="preview-grid">/);
  assert.doesNotMatch(v23, /id="demo-public"/);
  const banner = readFileSync(path.join(__dirname, '../previews/assets/banner-preview.js'), 'utf8');
  assert.match(banner, /填了就会显示在广告详情里；不想公开的留空/);
  assert.match(banner, /if\(!draft.publicPhone\)draft.phone='';if\(!draft.publicAddress\)draft.address='';/);
  assert.doesNotMatch(banner, /id="error-summary"|id="public-phone"|id="public-address"/);
});

test('Banner subpages retain entry context, order period and local cover fallback', () => {
  const script = readFileSync(path.join(__dirname, '../previews/assets/banner-preview.js'), 'utf8');
  assert.match(script, /if\(p==='next'\)q\.set\('period','next'\)/);
  assert.match(script, /page==='12'&&sourcePage==='13'\?'13':'11'/);
  assert.match(script, /merchantSource\?'v23\.html\?entry=return-ad'/);
  assert.match(script, /localImages\.get\(form\.localImageId\)\|\|savedCover\(form\.localImageId\)/);
  assert.match(script, /sessionStorage\.setItem\('o2o-banner-cover:'\+token,thumb\)/);
  assert.match(script, /if\(a==='schedule-accept'\)\{M\.acceptSchedule\(s,pool,canFirst\(s\)\)/);
});
