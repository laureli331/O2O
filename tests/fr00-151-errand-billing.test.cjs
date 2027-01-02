'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { buildSync } = require('esbuild');
const { outputFiles: [bundle] } = buildSync({ entryPoints: ['packages/shared/src/application/errand-billing.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = { exports: {} };
new Function('module', 'exports', bundle.text)(mod, mod.exports);
const { createErrandBilling, billScheduledAt } = mod.exports;

test('FR00-151 signed corrections allocate to earlier dues once, roll back and recover', async t => {
  let now = billScheduledAt('2027-01'), revision = 0, fail = '', lose = false;
  let state = { bills: {}, items: {}, dues: {}, credits: {}, allocations: {}, settlements: {}, controls: { a: 0, b: 0 } };
  const caseApprovals = [];
  const commissions = {}, trades = {}, bindings = {};
  const jan = Date.parse('2027-01-20T12:00:00+08:00'), feb = Date.parse('2027-02-20T12:00:00+08:00');
  function source(id, amount, at, account = 'a') {
    const basis = Math.round(amount / .03);
    commissions[id] = { _id: id, tradeId: id, accountId: account, debtorId: account, formedAt: at,
      month: new Date(at + 28800000).toISOString().slice(0,7), policyId: 'p', termsId: 't-' + id,
      commissionTerms: { rateBasisPoints: 300, capFen: null }, basisFen: basis, rateBps: 300, capFen: null, commissionFen: amount };
    trades[id] = { _id: id, state: 'ended', applicantAccountId: account, termsId: 't-' + id, policyId: 'p',
      commissionTerms: { rateBasisPoints: 300, capFen: null }, dueAt: at - 2, endedAt: at - 1 };
    bindings[id] = { terms: { serviceFeeFen: basis } };
  }
  source('old-unpaid', 80, jan); source('old-paid', 100, jan); source('new', 60, feb);
  const adj = { _id: 'adjust', commissionId: 'old-paid', state: 'approved', month: '2027-02',
    approvedAt: feb, deltaFen: -100 };
  let adjustments = [adj];
  const values = o => Object.values(o);
  const ports = {
    async atomic(work) {
      const rev = revision, draft = structuredClone(state), initial = JSON.stringify(state);
      const result = await work(draft);
      if (JSON.stringify(draft) !== initial) {
        if (rev !== revision) throw Error('CONFLICT');
        state = draft; revision++;
        if (lose) { lose = false; throw Error('LOST_RESPONSE'); }
      }
      return result;
    },
    now: () => now, hash: s => createHash('sha256').update(s).digest('hex'),
    readCommission: async (_, k) => commissions[k] ?? null, readTrade: async (_, k) => trades[k] ?? null,
    readBinding: async (_, k, a) => commissions[k]?.debtorId === a ? bindings[k] : null,
    inventory: async (_, a, month) => ({ complete: true,
      items: values(commissions).filter(c => c.debtorId === a && c.month === month).map(c => c._id),
      adjustments: adjustments.filter(c => c.month === month && commissions[c.commissionId]?.debtorId === a) }),
    ledger: async (tx, a) => ({ complete: true, bills: values(tx.bills).filter(b => b.debtorId === a),
      credits: values(tx.credits).filter(c => c.ownerId === a),
      dues: values(tx.dues).filter(d => d.debtorId === a),
      allocations: values(tx.allocations).filter(x => tx.bills[x.billId]?.debtorId === a),
      caseApprovals: caseApprovals.filter(p => p.action.ownerId === a),
      approvedAdjustments: adjustments.filter(c => commissions[c.commissionId]?.debtorId === a) }),
    findBill: async (tx, a, m) => values(tx.bills).find(b => b.debtorId === a && b.month === m) ?? null,
    readBill: async (tx, k) => tx.bills[k] ?? null,
    readSettlement: async (tx, k) => tx.settlements[k] ?? null,
    readCredit: async (tx, k) => tx.credits[k] ?? null,
    listBills: async (tx, a) => ({ complete: true, items: values(tx.bills).filter(b => b.debtorId === a) }),
    listItems: async (tx, b) => ({ complete: true, items: values(tx.items).filter(i => i.billId === b) }),
    listDues: async (tx, i) => ({ complete: true, items: values(tx.dues).filter(d => d.itemId === i) }),
    readAccountControl: async (tx, a) => ({ accountId: a, revision: tx.controls[a] }),
    updateAccountControlIfCurrent: async (tx, a, r, n) => {
      if (tx.controls[a] !== r) return 0; tx.controls[a] = n; return 1;
    },
    async insert(tx, collection, k, value) {
      if (fail === 'insert:' + collection) throw Error('FAIL');
      assert.equal(tx[collection][k], undefined); tx[collection][k] = structuredClone(value);
    },
    async update(tx, collection, k, value) {
      if (fail === 'update:' + collection) throw Error('FAIL');
      assert.ok(tx[collection][k]); Object.assign(tx[collection][k], value);
    },
  };
  const billing = createErrandBilling(ports);
  const old = await billing.issue('a', '2027-01');
  const originalBill = structuredClone(state.bills[old.billId]);
  const paid = values(state.dues).find(d => d.originalFen === 100);
  paid.appliedFen = 100; paid.state = 'cleared';
  now = billScheduledAt('2027-02');
  const before = structuredClone(state);
  for (fail of ['insert:items', 'insert:dues', 'insert:credits', 'update:dues', 'insert:allocations', 'insert:bills']) {
    await assert.rejects(billing.issue('a', '2027-02'), /FAIL/);
    assert.deepEqual(state, before, fail);
  }
  fail = ''; lose = true;
  await assert.rejects(billing.issue('a', '2027-02'), /LOST_RESPONSE/);
  const current = await billing.lookup('a', '2027-02');
  assert.deepEqual([current.dueFen, current.itemCount], [40, 2]);
  assert.deepEqual(await billing.issue('a', '2027-02'), current);
  const detail = await billing.detail('a', current.billId);
  assert.deepEqual([detail.bill.grossFen, detail.bill.positiveFen, detail.bill.creditToEarlierFen,
    detail.bill.currentCreditUsedFen, detail.bill.creditCarryFen, detail.bill.outstandingFen], [-40, 60, 80, 20, 0, 40]);
  assert.deepEqual(detail.allocations.map(a => a.amountFen).sort((a,b) => a-b), [20,80]);
  assert.equal((await billing.detail('a', old.billId)).bill.outstandingFen, 0);
  assert.equal((await billing.detail('a', old.billId)).bill.state, 'cleared');
  assert.deepEqual(state.bills[old.billId], originalBill);
  assert.equal(await billing.detail('b', current.billId), null);
  assert.deepEqual(await billing.list('b'), []);
  assert.equal(values(state.credits)[0].usedFen, 100);
  adjustments.push({ _id: 'adjust-2', commissionId: 'new', state: 'approved', month: '2027-03',
    approvedAt: Date.parse('2027-03-20T12:00:00+08:00'), deltaFen: -60 });
  now = billScheduledAt('2027-03');
  const march = await billing.issue('a', '2027-03');
  assert.equal(march.state, 'zero');
  const marchDetail = await billing.detail('a', march.billId);
  assert.deepEqual([marchDetail.bill.creditToEarlierFen, marchDetail.bill.creditCarryFen], [40, 20]);
  assert.equal((await billing.detail('a', current.billId)).bill.state, 'cleared');
  source('april', 30, Date.parse('2027-04-20T12:00:00+08:00'));
  now = billScheduledAt('2027-04');
  const concurrent = await Promise.allSettled([billing.issue('a', '2027-04'), billing.issue('a', '2027-04')]);
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
  const april = await billing.lookup('a', '2027-04');
  assert.equal(april.dueFen, 10);
  const aprilDetail = await billing.detail('a', april.billId);
  assert.deepEqual([aprilDetail.bill.creditUsedFen, aprilDetail.bill.currentCreditUsedFen], [20, 0]);
  assert.equal(aprilDetail.credits[0].remainingFen, 0);
  assert.deepEqual(await billing.issue('a', '2027-04'), april);
  assert.equal(values(state.credits).every(c => c.usedFen === c.amountFen), true);
  const aprilDue = values(state.dues).find(d => d.billId === april.billId);
  aprilDue.appliedFen = 10; aprilDue.state = 'cleared';
  source('may', 20, Date.parse('2027-05-20T12:00:00+08:00'));
  now = billScheduledAt('2027-05');
  const may = await billing.issue('a', '2027-05');
  const root = values(state.dues).find(d => d.billId === may.billId);
  root.state = 'split';
  state.dues['may-paused'] = { ...root, _id: 'may-paused', parentId: root._id, originalFen: 10, state: 'paused' };
  state.dues['may-open'] = { ...root, _id: 'may-open', parentId: root._id, originalFen: 10, state: 'pending' };
  adjustments.push({ _id: 'adjust-may', commissionId: 'may', state: 'approved', month: '2027-06',
    approvedAt: Date.parse('2027-06-20T12:00:00+08:00'), deltaFen: -20 });
  now = billScheduledAt('2027-06');
  const june = await billing.issue('a', '2027-06');
  const juneDetail = await billing.detail('a', june.billId);
  assert.deepEqual([juneDetail.bill.creditToEarlierFen, juneDetail.bill.creditCarryFen], [10, 10]);
  const mayDetail = await billing.detail('a', may.billId);
  assert.deepEqual([mayDetail.bill.pausedFen, mayDetail.bill.outstandingFen, mayDetail.bill.payableFen], [10, 10, 0]);
  assert.equal(state.dues['may-paused'].creditFen, 0);
  await t.test('FR00-152 case balance carries over without changing gross or touching paused dues', async () => {
    source('july', 60, Date.parse('2027-07-20T12:00:00+08:00'));
    now = billScheduledAt('2027-07');
    const july = await billing.issue('a', '2027-07');
    assert.equal(july.dueFen, 50);
    const target = { type: 'commission', id: 'old-unpaid' };
    const approvedAt = Date.parse('2027-08-20T12:00:00+08:00');
    const proof = {
      case: { _id: 'case-152', kind: 'investigation', state: 'closed', target, closedAt: approvedAt - 1, conclusion: 'verified' },
      action: { _id: 'approval-152', caseId: 'case-152', action: 'credit.approved', target, ownerId: 'a',
        actorId: 'operator', amountFen: 80, reason: 'approved', afterState: 'closed', createdAt: approvedAt },
      access: { accountId: 'operator', state: 'active', grantedAt: approvedAt, permissions: ['credit.approve'],
        commissionIds: [target.id] },
      hasAdjustment: false,
    };
    caseApprovals.push(proof);
    now = billScheduledAt('2027-08');
    const before = structuredClone(state);
    const concurrent = await Promise.allSettled([billing.issue('a', '2027-08'), billing.issue('a', '2027-08')]);
    assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
    const receipt = await billing.lookup('a', '2027-08');
    assert.equal(receipt.appliedFen, 50);
    assert.deepEqual(state.bills, before.bills);
    assert.deepEqual(state.dues['may-paused'], before.dues['may-paused']);
    assert.deepEqual(await billing.list('a', '2027-08'), []);
    assert.equal(await billing.lookup('b', '2027-08'), null);
    const [creditId] = receipt.creditIds;
    const julyDetail = await billing.detail('a', july.billId);
    assert.equal(julyDetail.credits.find(c => c.creditId === creditId).remainingFen, 30);
    assert.equal(julyDetail.bill.outstandingFen, 0);
    source('september', 40, Date.parse('2027-09-20T12:00:00+08:00'));
    now = billScheduledAt('2027-09');
    const next = await billing.issue('a', '2027-09');
    const detail = await billing.detail('a', next.billId);
    assert.deepEqual([detail.bill.grossFen, detail.bill.positiveFen, detail.bill.creditUsedFen,
      detail.bill.currentCreditUsedFen, detail.bill.dueFen], [40, 40, 30, 0, 10]);
    assert.deepEqual(detail.allocations.map(a => a.amountFen), [50, 30]);
    assert.equal(detail.credits[0].remainingFen, 0);
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].source.type, 'commission');
    assert.deepEqual(await billing.issue('a', '2027-08'), receipt);
    assert.deepEqual(await billing.issue('a', '2027-09'), next);
    assert.equal(values(state.credits).filter(c => c.source.type === 'case').length, 1);
    assert.equal(values(state.allocations).filter(a => a.source.id === creditId).length, 2);
  });
});
