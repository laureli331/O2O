'use strict';

const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { singleTrade } = require('../../tools/fr00-99-repair-budget.cjs');
const { expiresAt } = require('./fr00-95-supplement.cjs');

const actions = {
  startTransaction: 'start', commitTransaction: 'commit', abortTransaction: 'rollback',
  getDocument: 'read', insertDocument: 'write', modifyDocument: 'write',
};

async function verifySingleTrade(ctx, s, host, other, mode) {
  const { f, applicant, fees, collections } = ctx;
  const data = await s.revised('fr110');
  const { tradeId } = data;
  const request = data.decide('confirm', data.next.feeVersionId);
  const recovery = s.bindSupplement();
  const committed = mode !== 'single trade SDK guard';
  const unknown = mode === 'unknown SDK guard';
  f.setClock(expiresAt);
  await host.seal(tradeId, expiresAt - 1);
  assert.equal(f.snapshotKeys().size, 60);
  const directory = mkdtempSync(join(tmpdir(), 'fr00-110-'));
  singleTrade.createLedger(directory, 0, tradeId);
  const scope = new AsyncLocalStorage();
  const trace = [];
  const rights = {
    sp09_wechat_bindings: ['r', '', 'r'],
    sp09_account_controls: ['ru', 'ru', ''],
    sp08_selection_trades: ['ru', 'ru', 'r'],
    sp08_fr00_26_idempotency_candidate: ['ri', '', 'r'],
    sp08_tx02_local_outbox: ['i', '', ''],
    synthetic_fr72_terms: ['r', '', ''],
    synthetic_linked_stages: ['ru', 'r', 'r'],
    synthetic_cancellation_fees: ['ru', 'r', 'r'],
    synthetic_linked_facts: ['ru', '', ''],
    synthetic_proposal_facts: ['ru', '', ''],
    synthetic_linked_settlements: ['ru', 'ru', ''],
    synthetic_fr85_proof_scope: ['r', '', ''],
    synthetic_fr95_admissions: ['riu', '', ''],
    synthetic_fr95_commissions: ['r', 'ri', ''],
    synthetic_fr95_objections: ['r', 'r', ''],
    synthetic_fr97_trade_order: ['ru', 'r', ''],
  };
  const observedRights = new Set();
  f.guardRequests(async (params, stub) => {
    const sender = scope.getStore();
    assert.ok(sender, 'unreserved SDK call');
    const action = params.action.startsWith('database.') && actions[params.action.split('.')[1]];
    if (params.action === 'database.insertDocument') assert.equal(params.data.length, 1);
    const { result } = await sender(action, entry => {
      if (['read', 'write'].includes(action)) {
        const role = entry.id === request.requestId ? 0 : entry.kind === 'read' ? 2 : 1;
        const permission = action === 'read' ? 'r' : params.action === 'database.insertDocument' ? 'i' : 'u';
        const name = params.collectionName;
        assert.ok(rights[name]?.[role].includes(permission), name + ':' + permission);
        observedRights.add(name + ':' + role + ':' + permission);
      }
      trace.push([entry.id, params.collectionName, params.action]);
      return stub();
    });
    return result;
  });
  async function run(entries) {
    const outcomes = await singleTrade.runSynthetic(directory, () => 1, entries, async (entry, send) => {
      const call = entries.find(item => item.id === entry.id);
      const result = await scope.run(send, call.invoke);
      assert.equal(result.status, call.expected);
      if (entry.kind === 'read') assert.equal(result.value.original.requestId, request.requestId);
      return result.status === 'unknown' ? 'unknown' : 'known';
    });
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    return outcomes.map(result => result.value);
  }
  const write = (id, subject, operation, key, invoke, expected) => ({
    id, tradeId, phase: 1, kind: 'mutation', original: { subject, operation, key }, invoke, expected,
  });
  const a = write(request.requestId, 'applicant', 'fee.decide', request.operationKey,
    () => s.send('fee', request, applicant), unknown ? 'unknown' : 'succeeded');
  const b = (id, expected) => write(id, 'scheduler', 'job.formCommission', id,
    () => other.scanRepairSupplement(tradeId, { ...s.job(tradeId, 'job.formCommission'), requestId: id }), expected);
  const entered = ctx.latch(), resume = ctx.latch();
  let observed = 0;
  f.onCommit(async session => {
    if (![...session.writes.keys()].some(key => key.startsWith(s.mapping.admissions + '/'))) return;
    const index = ++observed;
    if (index === (committed ? 2 : 1)) {
      entered.release();
      await resume.waiting;
      return unknown;
    }
  });
  const first = b(committed ? 'B2' : 'B1', 'deferred');
  const scan = first.invoke;
  first.invoke = async () => {
    await entered.waiting;
    try {
      f.setClock(expiresAt + 1);
      assert.equal(f.all(s.mapping.admissions).some(row => row.requestId === request.requestId), committed);
      const result = await scan();
      assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
      assert.equal(f.all(s.mapping.commissions).length, 0);
      return result;
    } finally { resume.release(); }
  };
  const offset = f.calls.length;
  assert.deepEqual(await run([a, first]), [unknown ? 'unknown' : 'known', 'known']);
  assert.equal(f.all(s.mapping.commissions).length, 0);
  assert.equal(f.read(fees, data.next.feeVersionId).state, 'effective');
  if (unknown) {
    await assert.rejects(run([b('B3', 'succeeded')]), /unknown outcome/);
    await run([{ id: 'R', tradeId, phase: 2, kind: 'read', original: { id: a.id, ...a.original },
      expected: 'succeeded', invoke: () => s.lookup('fee', request, applicant, recovery) }]);
  } else {
    assert.deepEqual(await run([b('B3', 'succeeded')]), ['known']);
    assert.equal(f.all(s.mapping.commissions).length, 1);
    assert.equal(f.all(s.mapping.commissions)[0].commissionFen, 101);
  }
  assert.equal(trace.length, f.calls.length - offset);
  const count = id => trace.filter(row => row[0] === id).length;
  assert.deepEqual([count(a.id), count(first.id), count('B3'), count('R')],
    [105, committed ? 4 : 10, unknown ? 0 : 21, unknown ? 7 : 0]);
  assert.equal(trace.some(([id, , action]) => id === 'R' && /insert|modify/.test(action)), false);
  assert.equal(trace.filter(([id, name, action]) => id === a.id && name === ctx.outbox && action === 'database.insertDocument').length, 2);
  const expected = Object.entries(rights).flatMap(([name, roles]) => roles.flatMap((rules, role) =>
    role === (unknown ? 1 : 2) ? [] : [...rules].map(op => name + ':' + role + ':' + op)));
  const actual = [...observedRights].filter(key => !unknown || !key.includes(':1:'));
  assert.deepEqual(actual.sort(), expected.sort());
  assert.ok(!trace.some(([, name]) => name === ctx.tables.qualifications));
}

module.exports = { verifySingleTrade };
