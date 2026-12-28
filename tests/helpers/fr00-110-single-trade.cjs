'use strict';

const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { singleTrade, singleTradeProjection } = require('../../tools/fr00-99-repair-budget.cjs');
const { syntheticAnchor } = require('./fr00-114-anchor.cjs');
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
  const capacity = singleTradeProjection();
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
  const trial = mode.startsWith('trial');
  const manifest = trial ? { tradeId, feeId: request.objectId, publisherId: ctx.owner, applicantId: 'applicant',
    requestId: request.requestId, operationKey: request.operationKey } : undefined;
  const directory = mkdtempSync(join(tmpdir(), 'fr00-110-'));
  const anchor = syntheticAnchor();
  singleTrade.createLedger(directory, 0, tradeId, anchor);
  const ledger = { directory, anchor, clock: () => 1 };
  let recovery = s.bindSupplement(manifest, ledger);
  const confirmation = trial ? s.bindSupplement(manifest, ledger) : undefined;
  if (trial) other = s.bindSupplement(manifest, ledger);
  const committed = mode !== 'single trade SDK guard';
  const existing = mode.startsWith('existing trade');
  const triple = trial || existing || mode.startsWith('triple');
  const missingReceipt = mode.includes('missing receipt');
  const revoked = mode.includes('revoked');
  const unknown = mode.includes('unknown') || revoked;
  f.setClock(expiresAt);
  await host.seal(tradeId, expiresAt - 1);
  assert.equal(f.snapshotKeys().size, 60);
  const historyKeys = f.snapshotKeys();
  if (triple) await prepareProjection(ctx, s, data, missingReceipt);
  if (existing) {
    f.removeFixture(ctx.tables.qualifications, ctx.owner);
    f.removeFixture(ctx.tables.qualifications, 'applicant');
  }
  const initialKeys = f.snapshotKeys();
  const allowedKeys = new Set(initialKeys);
  const bounded = mode.startsWith('trial bounded');
  let guard;
  if (trial) {
    const { documentId } = ctx.createIdempotencyDocumentId({
      trustedScope: JSON.stringify([manifest.applicantId, manifest.feeId]),
      operation: 'public.fee.decide', operationKey: manifest.operationKey,
    }, f.gatewayConfig.sha256);
    allowedKeys.add(collections.idempotency + '/' + documentId);
    allowedKeys.add(s.mapping.admissions + '/' + documentId);
    allowedKeys.add(s.mapping.commissions + '/' + tradeId);
    allowedKeys.add(s.mapping.objections + '/' + tradeId);
    allowedKeys.add(ctx.proofScope + '/' + request.objectId);
    allowedKeys.add(ctx.proofScope + '/' + data.base.feeVersionId);
    if (bounded) {
      const { rowGuard } = require('./fr00-115-rows.cjs');
      guard = rowGuard({ manifest, fixtures: initialKeys, receiptId: documentId, mapping: s.mapping,
        sha256: f.gatewayConfig.sha256, names: { ...ctx, idempotency: collections.idempotency,
          controls: ctx.tables.controls, order: 'synthetic_fr97_trade_order', stageId: data.base.stageId,
          baseFeeId: data.base.feeVersionId } });
    }
  }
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
  if (trial) rights[ctx.tables.qualifications] = ['r', 'r', ''];
  f.guardRequests(async (params, stub) => {
    const scoped = scope.getStore();
    assert.ok(scoped, 'unreserved SDK call');
    const action = params.action.startsWith('database.') && actions[params.action.split('.')[1]];
    if (params.action === 'database.insertDocument') assert.equal(params.data.length, 1);
    const transport = entry => {
      if (['read', 'write'].includes(action)) {
        const role = entry.id === request.requestId ? 0 : entry.kind === 'read' ? 2 : 1;
        const permission = action === 'read' ? 'r' : params.action === 'database.insertDocument' ? 'i' : 'u';
        const name = params.collectionName;
        assert.ok(rights[name]?.[role].includes(permission), name + ':' + permission);
        if (trial) {
          const row = permission === 'i' ? JSON.parse(params.data[0]) : JSON.parse(params.query);
          const key = name + '/' + row._id;
          if (name === ctx.outbox) {
            assert.equal(row.tradeId, tradeId);
            assert.equal(row.feeId, manifest.feeId);
            assert.equal(row.requestId, manifest.requestId);
            assert.ok([manifest.publisherId, manifest.applicantId].includes(row.recipientId));
          } else assert.ok(allowedKeys.has(key), key);
          if (name === ctx.tables.qualifications && role === 0) assert.equal(row._id, manifest.applicantId);
          if (name === ctx.tables.bindings) {
            const expected = mode.includes('unauthorized') ? manifest.publisherId : manifest.applicantId;
            assert.equal(f.read(name, row._id)?.accountId, expected);
          }
        }
        if (triple && !missingReceipt && permission === 'r') {
          const key = name + '/' + JSON.parse(params.query)._id;
          assert.ok(!historyKeys.has(key) || initialKeys.has(key), 'omitted history row: ' + key);
        }
        observedRights.add(name + ':' + role + ':' + permission);
      }
      trace.push([entry.id, params.collectionName, params.action, params.transactionId, params.query && JSON.parse(params.query)._id]);
      return stub();
    };
    if (bounded) return guard.dispatch(scoped, params, () => transport(scoped));
    if (trial) return transport(scoped);
    return (await scoped(action, transport)).result;
  });
  async function run(entries) {
    const execute = trial ? confirmation.runTrial : (batch, invoke) => singleTrade.runSynthetic(directory, ledger.clock, batch, invoke, anchor);
    const outcomes = await execute(entries, async (entry, send) => {
      if (entries.length === 3) {
        const { pending } = singleTrade.readLedger(directory, anchor);
        assert.deepEqual(pending.map(item => item.id), [request.requestId, 'B1', 'B2']);
        assert.equal(pending.reduce((sum, item) => sum + item.sdk, 0), 384);
      }
      const call = entries.find(item => item.id === entry.id);
      let result;
      try {
        const pending = scope.run(trial ? entry : send, call.invoke);
        if (mode === 'trial contention SDK guard' && entry.id === a.id) {
          const restart = s.bindSupplement(manifest, ledger);
          await assert.rejects(restart.runTrial(entries, () => assert.fail()), /unresolved reservation/);
          assert.equal((await a.invoke()).status, 'rejected');
        }
        result = await pending;
      } finally {
        if (entry.id === request.requestId) {
          for (const barrier of barriers) barrier.entered.release();
        }
      }
      assert.equal(result.status, call.expected);
      if (entry.kind === 'read') {
        assert.equal(result.requestId, entry.id);
        if (result.status === 'succeeded') {
          assert.equal(result.value.original.requestId, request.requestId);
          assert.equal(result.value.original.status, 'succeeded');
        }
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
    () => s.send('fee', request, applicant, confirmation), unknown ? 'unknown' : missingReceipt ? 'rejected' : 'succeeded');
  const b = (id, expected) => write(id, 'scheduler', 'job.formCommission', id,
    () => other.scanRepairSupplement(tradeId, { ...s.job(tradeId, 'job.formCommission'), requestId: id }), expected);
  const barriers = (revoked ? [] : triple ? [1, 2] : [committed ? 2 : 1]).map(index => ({
    index, entered: ctx.latch(), resume: ctx.latch(),
  }));
  let observed = 0;
  f.onCommit(async session => {
    if (![...session.writes.keys()].some(key => key.startsWith(s.mapping.admissions + '/'))) return;
    const index = ++observed;
    if (revoked && index === 1) f.removeFixture(ctx.tables.qualifications, manifest.applicantId);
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
  if (trial) {
    const direct = [a, b('B1', 'deferred')];
    for (const call of direct) assert.equal((await call.invoke()).status, 'rejected');
    assert.equal((await s.lookup('fee', request, applicant, recovery, 'R')).status, 'rejected');
    assert.equal(f.calls.length, offset);
  }
  if (mode === 'trial anchor SDK guard') {
    const batch = [a, b('B1', 'deferred'), b('B2', 'deferred')];
    const path = join(directory, 'trial.jsonl');
    const fs = require('node:fs');
    const initial = fs.readFileSync(path);
    await assert.rejects(confirmation.runTrial(batch, async entry => {
      if (entry.id === a.id) {
        fs.writeFileSync(path, initial);
        await a.invoke();
      }
    }), /anchor mismatch/);
    assert.equal(f.calls.length, offset);
    await assert.rejects(confirmation.runTrial(batch, () => assert.fail()), /anchor mismatch/);
    return;
  }
  if (mode === 'trial host SDK guard') {
    const job = { ...s.job(tradeId, 'job.formCommission'), requestId: 'B1' };
    const different = s.bindSupplement({ ...manifest, feeId: data.base.feeVersionId }, ledger);
    const lifecycle = ctx.runtime.publicRepair.lifecycle;
    let verifications = 0;
    const mismatch = s.bindSupplement(manifest, ledger, { lifecycle: { ...lifecycle, readVerifiedInternalInvocation: facts => {
      verifications++;
      return { ...facts, requestId: 'B3' };
    } } });
    const batch = [a, b('B1', 'deferred'), b('B2', 'deferred')];
    const result = await confirmation.runTrial(batch, async entry => {
      if (entry.id === 'B1') {
        assert.equal((await different.scanRepairSupplement(tradeId, job)).status, 'rejected');
        assert.equal((await mismatch.scanRepairSupplement(tradeId, job)).status, 'rejected');
      }
    });
    assert.equal(verifications, 1);
    assert.equal(f.calls.length, offset);
    assert.deepEqual(result.map(item => item.value), ['unknown', 'unknown', 'unknown']);
    assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
    return;
  }
  if (mode === 'trial restart SDK guard') {
    const script = require.resolve('../../tools/fr00-99-repair-budget.cjs');
    const batch = [a, b('B1', 'deferred'), b('B2', 'deferred')];
    const child = require('node:child_process').spawnSync(process.execPath, ['-e', `
      const { singleTrade } = require(process.argv[1]);
      const anchor = require(process.argv[4]).syntheticAnchor(process.argv[5]);
      singleTrade.runSynthetic(process.argv[2], () => 1, JSON.parse(process.argv[3]), () => process.exit(0), anchor);
    `, script, directory, JSON.stringify(batch), require.resolve('./fr00-114-anchor.cjs'), anchor.directory]);
    assert.equal(child.status, 0, child.stderr.toString());
    assert.deepEqual(singleTrade.readLedger(directory, anchor).pending.map(item => item.id), [a.id, 'B1', 'B2']);
    const restart = s.bindSupplement(manifest, ledger);
    for (const attempts of [batch, [b('B3', 'succeeded')], [{ id: 'R', tradeId, phase: 2, kind: 'read',
      original: { id: a.id, ...a.original } }]]) {
      await assert.rejects(restart.runTrial(attempts, () => assert.fail()), /unresolved reservation/);
    }
    assert.equal(f.calls.length, offset);
    return;
  }
  if (mode === 'trial lost ledger SDK guard') {
    const batch = [a, b('B1', 'deferred'), b('B2', 'deferred')];
    await assert.rejects(confirmation.runTrial(batch, async entry => {
      if (entry.id !== a.id) return;
      const path = join(directory, 'trial.jsonl');
      require('node:fs').renameSync(path, path + '.interrupted');
      await a.invoke();
    }), /ENOENT/);
    assert.equal(f.calls.length, offset);
    return;
  }
  if (mode.includes('limit')) {
    const fee = { ...ctx.fee, async readFee(tx, id) {
      for (let i = 0; i < 128; i++) await ctx.fee.readFee(tx, id);
      return ctx.fee.readFee(tx, id);
    } };
    const limited = s.bindSupplement(manifest, ledger, { fee });
    if (!unknown) {
      const outcome = await confirmation.runTrial([a], async entry => {
        const result = await scope.run(entry, () => s.send('fee', request, applicant, limited));
        assert.equal(result.status, 'unknown');
      });
      assert.deepEqual(outcome.map(item => item.value), ['unknown']);
      assert.equal(trace.length, 128);
      assert.equal(trace.at(-1)[2], 'database.abortTransaction');
      assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
      assert.deepEqual(f.snapshotKeys(), initialKeys);
      return;
    }
    recovery = limited;
  }
  if (trial && ['missing', 'expired', 'mismatched', 'unauthorized'].some(name => mode.includes(name))) {
    const { qualifications } = ctx.tables;
    const deny = async (entry, expected = 'rejected') => {
      const { result, writes } = await s.unchanged(() => run([{ ...entry, expected }]));
      assert.deepEqual(writes, []);
      assert.deepEqual(result, ['known']);
    };
    const actor = manifest.applicantId;
    if (mode.includes('unauthorized')) {
      const before = f.calls.length;
      assert.throws(() => s.bindSupplement(manifest), /REPAIR_TRIAL_LEDGER_REQUIRED/);
      assert.throws(() => s.bindSupplement(manifest, { directory, clock: ledger.clock }), /REPAIR_TRIAL_LEDGER_REQUIRED/);
      assert.throws(() => s.bindSupplement({ ...manifest, applicantId: ctx.owner }, ledger), /REPAIR_TRIAL_INVALID_CONFIGURATION/);
      for (const [module, operation] of [['fee', 'history'], ['fee', 'propose'], ['trade', 'raiseObjection'],
        ['notification', 'list'], ['application', 'submit'], ['job', 'formCommission']]) {
        assert.deepEqual(await s.send(module, { ...request, operation }, applicant, confirmation), { transportError: 'ACCESS_DENIED' });
      }
      assert.equal(other.scanDue, undefined);
      assert.equal(other.expireTrade, undefined);
      assert.equal(other.http, undefined);
      assert.equal((await other.scanRepairSupplement('other', s.job('other', 'job.formCommission'))).status, 'rejected');
      assert.equal((await other.scanRepairSupplement(tradeId, s.job(tradeId, 'job.scanDue'))).status, 'rejected');
      assert.equal((await other.scanRepairSupplement(tradeId, applicant)).status, 'rejected');
      const job = s.job(tradeId, 'job.formCommission');
      for (const change of [{ environmentId: 'other' }, { tradeId: 'other' }, { requestId: '' }, { requestId: 'B4' }, { source: 'http' }]) {
        assert.equal((await other.scanRepairSupplement(tradeId, { ...job, ...change })).status, 'rejected');
      }
      for (const change of [{ environmentId: 'other' }, { appId: 'other' }, { source: 'http' }]) {
        assert.equal((await s.send('fee', request, { ...applicant, ...change }, confirmation)).status, 'rejected');
      }
      for (const change of [{ objectId: data.base.feeVersionId }, { requestId: 'wrong' }, { operationKey: 'wrong' }]) {
        assert.equal((await s.send('fee', { ...request, ...change }, applicant, confirmation)).status, 'rejected');
      }
      assert.deepEqual(await s.lookup('notification', request, applicant, recovery), { transportError: 'ACCESS_DENIED' });
      assert.equal((await s.lookup('fee', { ...request, objectId: data.base.feeVersionId }, applicant, recovery)).status, 'rejected');
      assert.equal(f.calls.length, before);
      await deny({ ...a, invoke: () => s.send('fee', request, ctx.invocation, confirmation) });
      assert.equal(trace.some(([, name]) => name === qualifications), false);
      return;
    }
    if (mode.includes('missing')) f.removeFixture(qualifications, actor);
    if (mode.includes('expired')) f.seed(qualifications, actor, { accountId: actor, phoneVerification: 'verified', identity: { state: 'expired' } });
    if (mode.includes('mismatched')) f.seed(qualifications, actor, { ...f.read(qualifications, actor), accountId: ctx.owner });
    await deny(a);
    await deny(b('B1', 'rejected'));
    f.qualify(actor);
    f.removeFixture(qualifications, ctx.owner);
    await deny(b('B2', 'rejected'));
    assert.equal(observed, 0);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    assert.deepEqual(trace.filter(([, name]) => name === qualifications).map(row => row[4]), [actor, ctx.owner, actor, ctx.owner]);
    return;
  }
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
  assert.equal(f.read(fees, data.next.feeVersionId).state, revoked ? 'pending' : 'effective');
  assert.equal(f.read(ctx.settlements, tradeId).serviceFen, revoked ? 1010 : 2010);
  const admission = f.all(s.mapping.admissions).find(row => row.requestId === request.requestId);
  assert.equal(admission.state, revoked ? 'received' : 'processed');
  if (revoked) assert.equal(f.read(ctx.trades, tradeId).supplementDecisionAdmissionId, admission._id);
  if (unknown) {
    await assert.rejects(run([b('B3', 'succeeded')]), /unknown outcome/);
    assert.deepEqual(singleTrade.readLedger(directory, anchor).unknownIds, [a.id]);
    if (bounded) assert.deepEqual(f.snapshotKeys(), new Set([...initialKeys, ...guard.attempted()]));
    if (trial) f.removeFixture(ctx.tables.qualifications, manifest.applicantId);
    await run([{ id: 'R', tradeId, phase: 2, kind: 'read', original: { id: a.id, ...a.original },
      expected: revoked || mode.includes('limit') ? 'unknown' : 'succeeded', invoke: () => s.lookup('fee', request, applicant, recovery, 'R') }]);
    if (mode.includes('limit')) {
      const reads = trace.filter(row => row[0] === 'R');
      assert.equal(reads.length, 16);
      assert.equal(reads.at(-1)[2], 'database.abortTransaction');
      assert.equal(reads.some(row => /insert|modify/.test(row[2])), false);
      assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
      return;
    }
  } else {
    assert.deepEqual(await run([b('B3', 'succeeded')]), ['known']);
    if (mode === 'trial contention SDK guard') {
      const restart = s.bindSupplement(manifest, ledger);
      await assert.rejects(restart.runTrial([b('B3', 'succeeded')], () => assert.fail()), /duplicate id|phase exhausted/);
    }
    if (mode === 'trial replay SDK guard' || bounded) {
      const restart = s.bindSupplement(manifest, ledger);
      const before = f.calls.length;
      const changed = { ...a, id: 'retry' };
      assert.equal((await s.send('fee', { ...request, requestId: changed.id }, applicant, restart)).status, 'rejected');
      for (const attempt of [a, changed, b('B1', 'deferred'), b('B3', 'succeeded')]) {
        await assert.rejects(restart.runTrial([attempt], () => assert.fail()), /duplicate id|phase exhausted/);
      }
      assert.equal(f.calls.length, before);
      const verify = state => ({
        hash: state.hash, tradeId, approved: true, stopped: true, proofId: 'commission-proof',
        manifestId: 'approved-rows', outcomes: ['succeeded', 'deferred', 'deferred', 'succeeded'],
      });
      assert.equal(singleTrade.assertCleanup(directory, anchor, verify), anchor.read());
      if (bounded) guard.assertCleanupKeys([...f.snapshotKeys()]);
    }
    assert.equal(f.all(s.mapping.commissions).length, 1);
    assert.equal(f.all(s.mapping.commissions)[0]._id, tradeId);
    assert.equal(f.all(s.mapping.commissions)[0].commissionFen, 101);
  }
  assert.deepEqual(sequence, [...scans.map(scan => scan.id), a.id, unknown ? 'R' : 'B3']);
  assert.equal(singleTrade.readLedger(directory, anchor).frozen, unknown);
  assert.equal(trace.length, f.calls.length - offset);
  if (bounded) {
    const approved = guard.approved();
    assert.equal(approved.size, 25);
    assert.equal(guard.attempted().size, unknown ? 4 : 5);
    // Four transitions, four entries and test-only reads for state, replay and cleanup assertions.
    assert.equal(anchor.counts.reads, trace.length + (unknown ? 14 : 18));
    if (unknown) assert.throws(() => singleTrade.assertCleanup(directory, anchor, () => assert.fail()), /cleanup blocked/);
    else assert.deepEqual(f.snapshotKeys(), approved);
  }
  const count = id => trace.filter(row => row[0] === id).length;
  if (trial) {
    const controls = trace.filter(([, name, action]) => name === ctx.tables.controls && action === 'database.modifyDocument');
    assert.deepEqual(new Set(controls.filter(([id]) => id === a.id).map(row => row[4])), new Set([manifest.publisherId, manifest.applicantId]));
    if (!unknown) assert.deepEqual(new Set(controls.filter(([id]) => id === 'B3').map(row => row[4])), new Set([manifest.publisherId, manifest.applicantId]));
  }
  if (revoked) {
    assert.equal(count('R'), 7);
    assert.equal(count('B3'), 0);
    assert.equal(trace.filter(([, name]) => name === ctx.tables.qualifications).length, 2);
    assert.equal(trace.some(([id, , action]) => id === 'R' && /insert|modify/.test(action)), false);
    return;
  }
  const expectedCounts = trial
    ? [107, 12, 6, unknown ? 0 : 23, unknown ? 7 : 0]
    : [105, triple || !committed ? 10 : 0, committed ? 4 : 0, unknown ? 0 : 21, unknown ? 7 : 0];
  assert.deepEqual([count(a.id), count('B1'), count('B2'), count('B3'), count('R')], expectedCounts);
  assert.equal(trace.some(([id, , action]) => id === 'R' && /insert|modify/.test(action)), false);
  assert.equal(trace.some(([id, , action]) => ['B1', 'B2'].includes(id) && /insert|modify/.test(action)), false);
  assert.equal(trace.filter(([, name, action]) => name === s.mapping.commissions && action === 'database.insertDocument').length,
    unknown ? 0 : 1);
  assert.equal(trace.filter(([id, name, action]) => id === a.id && name === ctx.outbox && action === 'database.insertDocument').length, 2);
  const expected = Object.entries(rights).flatMap(([name, roles]) => roles.flatMap((rules, role) =>
    role === (unknown ? 1 : 2) ? [] : [...rules].map(op => name + ':' + role + ':' + op)));
  const actual = [...observedRights].filter(key => !unknown || !key.includes(':1:'));
  assert.deepEqual(actual.sort(), expected.sort());
  const reads = trace.filter(([, name]) => name === ctx.tables.qualifications);
  if (!trial) assert.equal(reads.length, 0);
  else {
    assert.equal(reads.length, unknown ? 6 : 8);
    const applicantReads = reads.filter(([id]) => id === a.id);
    assert.equal(new Set(applicantReads.map(row => row[3])).size, 2);
    for (const [entry, , , tx] of reads) {
      const requests = trace.filter(row => row[0] === entry && row[3] === tx);
      assert.ok(requests.some(([, name]) => name === ctx.trades));
      if (entry === a.id || entry === 'B3') assert.ok(requests.some(([, , action]) => /insert|modify/.test(action)));
    }
  }
}

module.exports = { verifySingleTrade };
