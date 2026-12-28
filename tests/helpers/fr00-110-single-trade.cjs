'use strict';

const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { singleTrade, model } = require('../../tools/fr00-99-repair-budget.cjs');
const { expiresAt } = require('./fr00-95-supplement.cjs');

const actions = {
  startTransaction: 'start', commitTransaction: 'commit', abortTransaction: 'rollback',
  getDocument: 'read', insertDocument: 'write', modifyDocument: 'write',
};

async function prepareProjection(ctx, s, data, missingReceipt) {
  const { f, tables, collections, trades, termsCollection, stages, fees, decisionFacts, proposalFacts, settlements } = ctx;
  const { tradeId, base, next } = data;
  const trade = f.read(trades, tradeId);
  const parties = [trade.publisherAccountId, trade.applicantAccountId];
  const order = 'synthetic_fr97_trade_order';
  const watermark = f.read(order, tradeId);
  const keys = [
    [trades, tradeId], [termsCollection, trade.termsId], [stages, base.stageId],
    [proposalFacts, tradeId], [settlements, tradeId], [order, tradeId],
    [s.mapping.admissions, watermark.lastAdmissionId], [collections.idempotency, watermark.lastAdmissionId],
  ];
  for (const accountId of parties) {
    const bindings = f.all(tables.bindings).filter(row => row.accountId === accountId && row.active);
    assert.equal(bindings.length, 1);
    keys.push([tables.bindings, bindings[0]._id], [tables.controls, accountId], [tables.qualifications, accountId]);
  }
  for (const { feeVersionId: id } of [base, next]) {
    assert.ok(id.endsWith('_fee'));
    keys.push([fees, id], [decisionFacts, id]);
    if (!missingReceipt || id !== next.feeVersionId) keys.push([collections.idempotency, id.slice(0, -4)]);
  }
  const rows = keys.map(([name, id]) => {
    const row = f.read(name, id);
    assert.equal(row?._id, id, name);
    return { name, id, row: structuredClone(row) };
  });
  const capacity = model(true);
  const expectedKeys = rows.map(({ name, id }) => name + '/' + id);
  assert.equal(new Set(expectedKeys).size, rows.length);
  assert.ok(rows.length <= capacity.fixtureRows);
  assert.ok(2 * rows.length + 2 <= capacity.setup.fixture);
  f.useFreshStore();
  assert.equal(f.snapshotKeys().size, 0);
  const offset = f.calls.length;
  await f.writeFixtures(async tx => {
    for (const { name, id, row } of rows) {
      assert.equal((await tx.collection(name).add(row)).id, id);
    }
    for (const { name, id, row } of rows) {
      assert.deepEqual(await ctx.readDocument(tx, name, id), row);
    }
  });
  const calls = f.calls.slice(offset);
  const inserts = calls.filter(call => call.action === 'database.insertDocument');
  const reads = calls.filter(call => call.action === 'database.getDocument');
  assert.deepEqual(inserts.map(({ name, params }) => {
    assert.equal(params.data.length, 1);
    return name + '/' + JSON.parse(params.data[0])._id;
  }), expectedKeys);
  assert.deepEqual(reads.map(({ name, id }) => name + '/' + id), expectedKeys);
  assert.deepEqual([calls[0].action, calls.at(-1).action], ['database.startTransaction', 'database.commitTransaction']);
  assert.equal(calls.length, 2 * rows.length + 2);
  assert.ok(calls.length <= capacity.setup.fixture);
  assert.equal(inserts.length, missingReceipt ? 19 : 20);
  assert.deepEqual(f.snapshotKeys(), new Set(expectedKeys));
  assert.equal(trade.state, 'ended');
  assert.equal(trade.pendingFeeId, next.feeVersionId);
  assert.equal(trade.supplementDecisionAdmissionId, null);
  assert.deepEqual(f.read(stages, base.stageId).historyIds, [next.feeVersionId, base.feeVersionId]);
  assert.equal(f.read(decisionFacts, next.feeVersionId).baseFeeVersionId, base.feeVersionId);
  assert.equal(f.read(proposalFacts, tradeId).pendingFeeId, next.feeVersionId);
  assert.equal(f.read(fees, next.feeVersionId).expiresAt, expiresAt);
  assert.equal(f.read(fees, base.feeVersionId).state, 'effective');
  assert.equal(f.read(fees, next.feeVersionId).state, 'pending');
  assert.equal(f.read(stages, base.stageId).activeVersionId, base.feeVersionId);
  assert.equal(f.read(settlements, tradeId).serviceFen, 1010);
  assert.equal(f.read(s.mapping.admissions, watermark.lastAdmissionId).state, 'processed');
  assert.equal(watermark.sequence, 1);
  assert.equal(watermark.pending, false);
  assert.equal(watermark.through, expiresAt - 1);
  assert.equal(f.all(s.mapping.commissions).length, 0);
}

async function verifySingleTrade(ctx, s, host, other, mode) {
  const { f, applicant, fees, collections } = ctx;
  const data = await s.revised('fr110');
  const { tradeId } = data;
  const request = data.decide('confirm', data.next.feeVersionId);
  const recovery = s.bindSupplement();
  const committed = mode !== 'single trade SDK guard';
  const triple = mode.startsWith('triple');
  const missingReceipt = mode.includes('missing receipt');
  const unknown = mode.includes('unknown');
  f.setClock(expiresAt);
  await host.seal(tradeId, expiresAt - 1);
  assert.equal(f.snapshotKeys().size, 60);
  const historyKeys = f.snapshotKeys();
  if (triple) await prepareProjection(ctx, s, data, missingReceipt);
  const initialKeys = f.snapshotKeys();
  const directory = mkdtempSync(join(tmpdir(), 'fr00-110-'));
  singleTrade.createLedger(directory, 0, tradeId);
  const scope = new AsyncLocalStorage();
  const trace = [];
  const sequence = [];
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
        if (triple && !missingReceipt && permission === 'r') {
          const key = name + '/' + JSON.parse(params.query)._id;
          assert.ok(!historyKeys.has(key) || initialKeys.has(key), 'omitted history row: ' + key);
        }
        observedRights.add(name + ':' + role + ':' + permission);
      }
      trace.push([entry.id, params.collectionName, params.action]);
      return stub();
    });
    return result;
  });
  async function run(entries) {
    const outcomes = await singleTrade.runSynthetic(directory, () => 1, entries, async (entry, send) => {
      if (entries.length === 3) {
        const { pending } = singleTrade.readLedger(directory);
        assert.deepEqual(pending.map(item => item.id), [request.requestId, 'B1', 'B2']);
        assert.equal(pending.reduce((sum, item) => sum + item.sdk, 0), 384);
      }
      const call = entries.find(item => item.id === entry.id);
      let result;
      try {
        result = await scope.run(send, call.invoke);
      } finally {
        if (entry.id === request.requestId) {
          for (const barrier of barriers) barrier.entered.release();
        }
      }
      assert.equal(result.status, call.expected);
      if (entry.kind === 'read') {
        assert.equal(result.value.original.requestId, request.requestId);
        assert.equal(result.value.original.status, 'succeeded');
      }
      sequence.push(entry.id);
      return result.status === 'unknown' ? 'unknown' : 'known';
    });
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
    return outcomes.map(result => result.value);
  }
  const write = (id, subject, operation, key, invoke, expected) => ({
    id, tradeId, phase: 1, kind: 'mutation', original: { subject, operation, key }, invoke, expected,
  });
  const a = write(request.requestId, 'applicant', 'fee.decide', request.operationKey,
    () => s.send('fee', request, applicant), unknown ? 'unknown' : missingReceipt ? 'rejected' : 'succeeded');
  const b = (id, expected) => write(id, 'scheduler', 'job.formCommission', id,
    () => other.scanRepairSupplement(tradeId, { ...s.job(tradeId, 'job.formCommission'), requestId: id }), expected);
  const barriers = (triple ? [1, 2] : [committed ? 2 : 1]).map(index => ({
    index, entered: ctx.latch(), resume: ctx.latch(),
  }));
  let observed = 0;
  f.onCommit(async session => {
    if (![...session.writes.keys()].some(key => key.startsWith(s.mapping.admissions + '/'))) return;
    const index = ++observed;
    const barrier = barriers.find(item => item.index === index);
    if (barrier) {
      barrier.entered.release();
      await barrier.resume.waiting;
      return unknown && index === 2;
    }
  });
  const scans = barriers.map(({ index, entered, resume }) => {
    const scan = b('B' + index, 'deferred');
    const invoke = scan.invoke;
    scan.invoke = async () => {
      await entered.waiting;
      try {
        assert.ok(observed >= index, 'confirmation stopped before scan barrier');
        f.setClock(expiresAt + 1);
        const admission = f.all(s.mapping.admissions).find(row => row.requestId === request.requestId);
        assert.equal(Boolean(admission), index === 2);
        if (admission) {
          assert.equal(admission.state, 'received');
          assert.equal(admission.sequence, 2);
          assert.equal(admission.receivedAt, expiresAt);
        }
        const result = await invoke();
        assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
        assert.equal(f.read(ctx.settlements, tradeId).serviceFen, 1010);
        assert.equal(f.all(s.mapping.commissions).length, 0);
        return result;
      } finally { resume.release(); }
    };
    return scan;
  });
  const offset = f.calls.length;
  if (missingReceipt) {
    const confirm = a.invoke;
    a.invoke = async () => {
      const result = await confirm();
      assert.equal(result.error.code, 'FEE_FACTS_UNCONFIRMED');
      return result;
    };
    await run([a]);
    assert.equal(observed, 0);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
    assert.deepEqual(f.snapshotKeys(), initialKeys);
    return;
  }
  assert.deepEqual(await run([a, ...scans]), [unknown ? 'unknown' : 'known', ...scans.map(() => 'known')]);
  assert.equal(f.all(s.mapping.commissions).length, 0);
  assert.equal(f.read(fees, data.next.feeVersionId).state, 'effective');
  assert.equal(f.read(ctx.settlements, tradeId).serviceFen, 2010);
  assert.equal(f.all(s.mapping.admissions).find(row => row.requestId === request.requestId).state, 'processed');
  if (unknown) {
    await assert.rejects(run([b('B3', 'succeeded')]), /unknown outcome/);
    assert.deepEqual(singleTrade.readLedger(directory).unknownIds, [a.id]);
    await run([{ id: 'R', tradeId, phase: 2, kind: 'read', original: { id: a.id, ...a.original },
      expected: 'succeeded', invoke: () => s.lookup('fee', request, applicant, recovery) }]);
  } else {
    assert.deepEqual(await run([b('B3', 'succeeded')]), ['known']);
    assert.equal(f.all(s.mapping.commissions).length, 1);
    assert.equal(f.all(s.mapping.commissions)[0]._id, tradeId);
    assert.equal(f.all(s.mapping.commissions)[0].commissionFen, 101);
  }
  assert.deepEqual(sequence, [...scans.map(scan => scan.id), a.id, unknown ? 'R' : 'B3']);
  assert.equal(singleTrade.readLedger(directory).frozen, unknown);
  assert.equal(trace.length, f.calls.length - offset);
  const count = id => trace.filter(row => row[0] === id).length;
  assert.deepEqual([count(a.id), count('B1'), count('B2'), count('B3'), count('R')],
    [105, triple || !committed ? 10 : 0, committed ? 4 : 0, unknown ? 0 : 21, unknown ? 7 : 0]);
  assert.equal(trace.some(([id, , action]) => id === 'R' && /insert|modify/.test(action)), false);
  assert.equal(trace.some(([id, , action]) => ['B1', 'B2'].includes(id) && /insert|modify/.test(action)), false);
  assert.equal(trace.filter(([, name, action]) => name === s.mapping.commissions && action === 'database.insertDocument').length,
    unknown ? 0 : 1);
  assert.equal(trace.filter(([id, name, action]) => id === a.id && name === ctx.outbox && action === 'database.insertDocument').length, 2);
  const expected = Object.entries(rights).flatMap(([name, roles]) => roles.flatMap((rules, role) =>
    role === (unknown ? 1 : 2) ? [] : [...rules].map(op => name + ':' + role + ':' + op)));
  const actual = [...observedRights].filter(key => !unknown || !key.includes(':1:'));
  assert.deepEqual(actual.sort(), expected.sort());
  assert.ok(!trace.some(([, name]) => name === ctx.tables.qualifications));
}

module.exports = { verifySingleTrade };
