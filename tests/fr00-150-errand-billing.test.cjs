'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buildSync } = require('esbuild');
const { join } = require('node:path');
const { outputFiles: [bundle] } = buildSync({ entryPoints: [join(__dirname, '../packages/shared/src/application/errand-billing.ts')],
  bundle: true, platform: 'node', format: 'cjs', write: false });
const loaded = { exports: {} };
new Function('module', 'exports', bundle.text)(loaded, loaded.exports);
const { createErrandBilling, beijingBillingMonth, billScheduledAt } = loaded.exports;

test('FR00-150 Beijing formation month and independent payer bills preserve prior publications', async () => {
  const boundary = Date.parse('2027-02-01T00:00:00+08:00');
  assert.equal(beijingBillingMonth(boundary - 1), '2027-01');
  assert.equal(beijingBillingMonth(boundary), '2027-02');
  assert.equal(billScheduledAt('2027-01'), boundary + 600000);
  let now = boundary + 599999;
  let state = { bills: {}, items: {}, dues: {}, controls: { payerA: 0, payerB: 0 } };
  const commissions = {}, trades = {}, bindings = {};
  function source(key, account, at) {
    commissions[key] = { _id: key, tradeId: key, accountId: account, debtorId: account, formedAt: at,
      month: beijingBillingMonth(at), policyId: 'locked-policy', termsId: 'terms-' + key,
      commissionTerms: { rateBasisPoints: 300, capFen: null }, basisFen: 1000, rateBps: 300, capFen: null, commissionFen: 30 };
    trades[key] = { _id: key, state: 'ended', applicantAccountId: account, termsId: 'terms-' + key,
      policyId: 'locked-policy', commissionTerms: { rateBasisPoints: 300, capFen: null }, dueAt: at - 2, endedAt: at - 1 };
    bindings[key] = { terms: { serviceFeeFen: 1000 } };
  }
  source('a-jan', 'payerA', boundary - 1);
  source('a-feb', 'payerA', boundary);
  source('b-jan', 'payerB', boundary - 1);
  const ports = {
    async atomic(work) { const draft = structuredClone(state); const value = await work(draft); state = draft; return value; },
    now: () => now, hash: s => createHash('sha256').update(s).digest('hex'),
    readCommission: async (_tx, key) => commissions[key] ?? null,
    readTrade: async (_tx, key) => trades[key] ?? null,
    readBinding: async (_tx, key, account) => trades[key]?.applicantAccountId === account ? bindings[key] : null,
    inventory: async (_tx, account, month) => ({ complete: true, adjustments: [],
      items: Object.keys(commissions).filter(key => commissions[key].debtorId === account && commissions[key].month === month) }),
    ledger: async (tx, account) => ({ complete: true, bills: Object.values(tx.bills).filter(b => b.debtorId === account),
      credits: [], dues: [], allocations: [], approvedAdjustments: [] }),
    update: async () => { throw Error('unexpected update'); },
    findBill: async (tx, account, month) => Object.values(tx.bills).find(b => b.debtorId === account && b.month === month) ?? null,
    readBill: async (tx, key) => tx.bills[key] ?? null,
    listBills: async (tx, account) => ({ complete: true, items: Object.values(tx.bills).filter(b => b.debtorId === account) }),
    listItems: async (tx, bill) => ({ complete: true, items: Object.values(tx.items).filter(i => i.billId === bill) }),
    listDues: async (tx, item) => ({ complete: true, items: Object.values(tx.dues).filter(d => d.itemId === item) }),
    readAccountControl: async (tx, account) => ({ accountId: account, revision: tx.controls[account] }),
    updateAccountControlIfCurrent: async (tx, account, revision, next) => {
      if (tx.controls[account] !== revision) return 0;
      tx.controls[account] = next; return 1;
    },
    insert: async (tx, collection, key, value) => { assert.equal(tx[collection][key], undefined); tx[collection][key] = value; },
  };
  const billing = createErrandBilling(ports);
  await assert.rejects(billing.issue('payerA', '2027-01'), /BILL_NOT_SCHEDULED/);
  now++;
  const a = await billing.issue('payerA', '2027-01');
  const b = await billing.issue('payerB', '2027-01');
  assert.notEqual(a.billId, b.billId);
  assert.equal(a.dueFen, 30);
  assert.equal(b.dueFen, 30);
  assert.equal(await billing.detail('payerB', a.billId), null);
  assert.deepEqual((await billing.list('payerA')).map(v => v.billId), [a.billId]);
  assert.equal((await billing.detail('payerA', a.billId)).bill.dueAt, now + 72 * 3600000);
  await assert.rejects(billing.issue('payerA', '2027-02'), /BILL_NOT_SCHEDULED/);
  now = billScheduledAt('2027-02');
  const feb = await billing.issue('payerA', '2027-02');
  assert.deepEqual((await billing.list('payerA')).map(v => v.billId), [feb.billId, a.billId]);
  assert.deepEqual(await billing.lookup('payerA', '2027-01'), a);
  assert.deepEqual(await billing.issue('payerA', '2027-01'), a);
  const march = Date.parse('2027-03-01T00:00:00+08:00');
  source('a-free', 'payerA', march);
  commissions['a-free'].basisFen = 0;
  commissions['a-free'].commissionFen = 0;
  bindings['a-free'].terms.serviceFeeFen = 0;
  now = billScheduledAt('2027-03');
  const zero = await billing.issue('payerA', '2027-03');
  assert.equal(zero.state, 'zero');
  assert.equal(zero.dueFen, 0);
  const zeroDetail = await billing.detail('payerA', zero.billId);
  assert.equal(zeroDetail.bill.dueAt, undefined);
  assert.equal(zeroDetail.bill.paidFen, 0);
  assert.deepEqual(zeroDetail.items[0].dues, []);
});
