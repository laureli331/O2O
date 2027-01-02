'use strict';

const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { singleTrade, singleTradeProjection } = require('../../tools/fr00-99-repair-budget.cjs');
const { syntheticAnchor, controlledAnchor } = require('./fr00-114-anchor.cjs');
const { expiresAt } = require('./fr00-95-supplement.cjs');

const actions = {
  startTransaction: 'start', commitTransaction: 'commit', abortTransaction: 'rollback',
  getDocument: 'read', insertDocument: 'write', modifyDocument: 'write',
};

async function scanFromSnapshot(ctx, mapping, data, manifest, at, firstRead) {
  const { tradeId, publisherId, applicantId } = manifest;
  const fixedRows = [
    [ctx.trades, tradeId], [ctx.settlements, tradeId],
    [ctx.tables.qualifications, publisherId], [ctx.tables.qualifications, applicantId],
    [ctx.fees, data.base.feeVersionId], [ctx.fees, data.next.feeVersionId],
    [ctx.stages, data.base.stageId], [mapping.commissions, tradeId],
    [mapping.objections, tradeId], ['synthetic_fr97_trade_order', tradeId],
  ];
  const rows = new Map(fixedRows.map(([name, id]) =>
    [JSON.stringify([name, id]), structuredClone(ctx.f.read(name, id) ?? null)]));
  const reads = [];
  const read = name => async (scope, id) => {
    assert.equal(scope, rows);
    const key = JSON.stringify([name, id]);
    assert.ok(rows.has(key), 'read outside fixed trade snapshot');
    const row = structuredClone(rows.get(key));
    if (reads.length === 0) await firstRead(row);
    reads.push(name);
    return row;
  };
  const denyWrite = () => assert.fail('read-only scan attempted a business write');
  const service = ctx.createRepairFeeService({
    trial: { ...manifest, readQualification: read(ctx.tables.qualifications) },
    runAtomic: work => work(rows),
    readTrade: read(ctx.trades), readSettlement: read(ctx.settlements),
    readFee: read(ctx.fees), readStage: read(ctx.stages), nowMilliseconds: () => at,
    readAccountControl: denyWrite, updateAccountControlIfCurrent: denyWrite,
    applyDecision: denyWrite, createReceipt: denyWrite, notify: denyWrite,
    supplement: {
      readCommission: read(mapping.commissions), readFeeObjections: read(mapping.objections),
      ordering: { coverage: read('synthetic_fr97_trade_order'), record: denyWrite },
      updateTrade: denyWrite, insertCommission: denyWrite, updateSettlement: denyWrite,
    },
  });
  return { result: await service.scan(tradeId), reads };
}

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
  const singleRequestScan = mode.startsWith('triple single-request scan');
  const hostScan = mode.startsWith('trial native bound scan');
  const hostScanFault = hostScan && !mode.includes(' accepted ');
  // Fixed approved fixture, independent of the command submitted to the gateway.
  const manifest = trial || singleRequestScan ? { tradeId, feeId: request.objectId, publisherId: ctx.owner, applicantId: 'applicant',
    requestId: request.requestId, operationKey: request.operationKey,
    decisionDigest: f.gatewayConfig.sha256(JSON.stringify([1, '同意', null, null])) } : undefined;
  let directory = mkdtempSync(join(tmpdir(), 'fr00-110-'));
  let anchor = trial ? controlledAnchor() : syntheticAnchor();
  const capacityCase = mode.startsWith('trial native capacity');
  const controlledCase = mode === 'trial native capacity controlled window SDK guard';
  let now = capacityCase ? 3_010_000 : 1;
  const window = { batchId: 'synthetic-batch', environmentId: ctx.environmentId, instanceId: 'synthetic-instance',
    buildDigest: 'b'.repeat(64), segmentOrigin: 0,
    from: controlledCase ? 3_000_000 : capacityCase ? 599_999 : 0,
    through: controlledCase ? 5_700_000 : capacityCase ? 3_299_999 : 2_700_000 };
  const evidence = {
    tradeId, window, cutoff: now, reconciledThrough: now, validUntil: now + 10_000, segmentOrigin: 0,
    occupiedStarts: capacityCase ? Array.from({ length: 9 }, (_, index) => (index + 1) * 300_000) : [0],
    businessThrough: now + 10_000, cleanupFrom: now + 10_000, cleanupThrough: now + 20_000,
    additionalWindows: [], tailThrough: now + 21_000,
    references: Object.fromEntries(['identity', 'rowPermissions', 'sharedReservation', 'independentDigest',
      'billingWindows', 'pendingUsage', 'extraCosts'].map(field => [field, 'synthetic-' + field])),
    charges: { requests: 0, miniProgramCalls: 0, otherPoints: 0, cash: 0, retries: 0 },
  };
  evidence.snapshot = { source: 'synthetic-source', version: 1, cutoff: capacityCase ? now - 20_000 : now,
    balance: 30_000_000, pending: 1_000_000, adjustment: 0, proof: 'synthetic-v1', generation: 1 };
  let head = { window, snapshot: evidence.snapshot, occupiedStarts: [], generation: 1, stopped: false };
  const control = { stop: (bound, generation) => anchor.stop(bound, generation) };
  let ledger = { directory, anchor, control, clock: () => now };
  const authorized = mode.startsWith('trial native entry authorized');
  const gated = mode.startsWith('trial native entry');
  const entryDirectory = gated && mkdtempSync(join(tmpdir(), 'fr00-123-entry-'));
  const publishEvidence = sample => anchor.publish(head, sample);
  const committed = mode !== 'single trade SDK guard';
  const existing = mode.startsWith('existing trade');
  const triple = trial || existing || mode.startsWith('triple');
  const missingReceipt = mode.includes('missing receipt');
  const lateScan = mode.startsWith('trial native late scan');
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
  const native = mode.startsWith('trial native');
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
    const { rowGuard } = require('./fr00-115-rows.cjs');
    ledger.rows = { fixtures: [...initialKeys], names: { outbox: ctx.outbox, idempotency: collections.idempotency,
      controls: ctx.tables.controls, trades: ctx.trades, settlements: ctx.settlements, fees, decisionFacts: ctx.decisionFacts,
      stages: ctx.stages, proposalFacts: ctx.proposalFacts, order: 'synthetic_fr97_trade_order', stageId: data.base.stageId,
      baseFeeId: data.base.feeVersionId } };
    guard = rowGuard({ ...ledger.rows, manifest, receiptId: documentId, mapping: s.mapping, sha256: f.gatewayConfig.sha256 });
    singleTrade.createRowLedger(directory, capacityCase ? now - 1 : 0, tradeId, anchor, guard, window);
    publishEvidence(evidence);
  } else singleTrade.createLedger(directory, 0, tradeId, anchor);
  if (gated) {
    if (authorized) {
      const { launch } = require('./fr00-124-launch.cjs');
      ledger = await launch(ledger, { window, tradeId, digest: guard.digest, validUntil: evidence.validUntil }, ledger.clock);
    } else {
      ledger = require('../../tools/fr00-123-repair-entry.cjs').supervisor(entryDirectory)(ledger);
    }
    for (const change of [{ entry: undefined }, { control }, { directory: entryDirectory }]) {
      assert.throws(() => s.bindSupplement(manifest, { ...ledger, ...change }), /ENTRY/);
    }
    assert.throws(() => ledger.anchor.read(), /ENTRY/);
  }
  let receiptStore;
  let independentDecision = false;
  let secondBinding;
  const dispatches = [];
  const reader = {};
  if (hostScan) {
    receiptStore = controlledAnchor();
    receiptStore.advance(null, 'local-scan-sink');
    ledger.localScan = {
      executor: 'local-scan-executor',
      generation: 1,
      canReceive(binding) {
        const current = anchor.read(window);
        return current.head.stopped === false && binding.generation === current.head.generation &&
          !current.revoked?.includes('scheduler');
      },
      async send(binding) {
        dispatches.push(binding.requestId);
        if (binding.requestId === 'B2') secondBinding = binding;
        const rowsBefore = f.businessState();
        const sdkBefore = f.calls.length;
        const { result } = await scanFromSnapshot(ctx, s.mapping, data, manifest, expiresAt + 1, trade => {
          assert.equal(Boolean(trade.supplementDecisionAdmissionId), binding.requestId === 'B2');
        });
        assert.equal(result.status, 'deferred');
        assert.deepEqual(f.businessState(), rowsBefore);
        assert.equal(f.calls.length, sdkBefore);
        const proof = receiptStore.acceptSend(record => {
          assert.ok(!record.receipts?.some(item => item.binding.requestId === binding.requestId));
          return { binding, status: 'deferred' };
        });
        if (binding.requestId === 'B2' && mode.includes(' lost ')) return undefined;
        if (binding.requestId === 'B2' && mode.includes(' mismatch ')) return { ...proof, binding: { ...binding, key: 'B1' } };
        return proof;
      },
      readReceipt(binding) {
        return receiptStore.read(window).receipts?.find(item => item.binding.requestId === binding.requestId);
      },
      verifyReader: context => context === reader ? { role: 'R', subject: 'scheduler' } : null,
      confirmDecision(state, original) {
        assert.deepEqual(original, manifest);
        assert.equal(state.hash, secondBinding.reservation);
        return independentDecision;
      },
    };
  }
  let recovery = s.bindSupplement(trial ? manifest : undefined, trial ? ledger : undefined);
  const confirmation = trial ? s.bindSupplement(manifest, ledger) : undefined;
  if (trial) other = s.bindSupplement(manifest, ledger);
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
  if (!native) f.guardRequests(async (params, stub) => {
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
        assert.deepEqual(pending.map(item => item.sdk), trial ? [128, 16, 16] : [128, 128, 128]);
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
  if (mode === 'trial native SDK guard' || mode === 'trial native unknown SDK guard') {
    a.invoke = async () => {
      const before = f.calls.length;
      const state = f.businessState();
      for (const change of [
        { payload: { decision: '拒绝' } },
        { expectedVersion: 2 },
        { payload: { ...request.payload, reason: '改动理由' } },
        { payload: { ...request.payload, linkedChangeVersion: 2 } },
      ]) {
        const result = await s.send('fee', { ...request, ...change }, applicant, confirmation);
        assert.equal(observed, 0, 'unexpected admission for ' + JSON.stringify(change));
        assert.equal(f.calls.length, before);
        assert.deepEqual(f.businessState(), state);
        assert.equal(result.status, 'rejected');
      }
      const submitted = { ...request, payload: { ...request.payload } };
      const pending = s.send('fee', submitted, applicant, confirmation);
      submitted.payload.decision = '拒绝';
      return pending;
    };
  }
  const b = (id, expected) => write(id, 'scheduler', 'job.formCommission', id,
    () => other.scanRepairSupplement(tradeId, { ...s.job(tradeId, 'job.formCommission'), requestId: id }), expected);
  const checkOverlap = mode === 'triple B-1 overlap SDK guard';
  const lostScanReply = singleRequestScan && mode.includes('lost reply');
  const readOnlyOverlap = mode === 'trial native read-only overlap SDK guard';
  const scansDuringDecision = readOnlyOverlap || singleRequestScan;
  const blocked = [];
  let overlapAuthority;
  if (checkOverlap || scansDuringDecision) {
    const { fixture, applicant: actor, scheduler, scans, commission, executor } = require('./fr00-134-admission.cjs');
    const decision = { ...a.original, requestId: a.id, feeObject: request.objectId, digest: JSON.stringify(request) };
    const model = fixture(decision, scansDuringDecision ? tradeId : undefined, { bindScanResult: singleRequestScan });
    const accepted = model.admit(actor, decision);
    const probes = scans.map(scan => model.admit(scheduler, { ...scan, feeObject: request.objectId }));
    const permit = model.issue(actor, accepted);
    overlapAuthority = { model, probes, scheduler, actor, executor, permit, finalScan: { ...commission, feeObject: request.objectId } };
  }
  if (readOnlyOverlap) {
    const { model, scheduler, finalScan } = overlapAuthority;
    const active = new Map();
    const reads = [];
    const readable = guard.approved();
    // An absent objection is an expected read for this trade, never an allowed insert.
    readable.add(s.mapping.objections + '/' + tradeId);
    f.guardRequests((params, stub) => {
      const entry = scope.getStore();
      if (entry.id === 'B1' || entry.id === 'B2') {
        const { grant, verify } = active.get(entry.id);
        verify(ledger.clock());
        assert.ok(grant && grant.tradeId === tradeId && entry.tradeId === tradeId);
        assert.ok(['database.startTransaction', 'database.getDocument', 'database.commitTransaction',
          'database.abortTransaction'].includes(params.action), 'read grant cannot write');
        if (params.action === 'database.getDocument') {
          const key = params.collectionName + '/' + JSON.parse(params.query)._id;
          assert.ok(readable.has(key), 'outside fixed trade manifest');
        }
        reads.push(entry.id);
        assert.ok(reads.filter(id => id === entry.id).length <= grant.limit);
      }
      return stub();
    });
    overlapAuthority.scan = (probe, invoke) => model.scan(scheduler, probe, tradeId, async (grant, verify) => {
      active.set(grant.request.requestId, { grant, verify });
      try {
        return await invoke();
      } finally {
        active.delete(grant.request.requestId);
      }
    });
    overlapAuthority.checkReads = () => {
      assert.deepEqual(['B1', 'B2'].map(id => reads.filter(value => value === id).length), [12, 6]);
      assert.equal(active.size, 0);
      assert.throws(() => model.admit(scheduler, finalScan), /terminal outcome pending/);
    };
  }
  const singleRequestScans = [];
  if (singleRequestScan) {
    const { model, scheduler, actor, executor, probes, finalScan } = overlapAuthority;
    overlapAuthority.scan = async probe => {
      const index = probes.indexOf(probe);
      await assert.rejects(model.scan(actor, probe, tradeId, assert.fail), /unauthorized scan/);
      await assert.rejects(model.scan(scheduler, probe, tradeId + '-other', assert.fail), /unauthorized scan/);
      const scan = () => model.scan(scheduler, probe, tradeId, async (grant, _verify, receive) => {
        assert.equal(grant.tradeId, tradeId);
        assert.equal(grant.request.requestId, 'B' + (index + 1));
        const proof = await receive(executor, async () => {
          const before = f.businessState();
          const sdkCalls = f.calls.length;
          let afterFirstRead = false;
          const snapshotContext = { ...ctx, f: { read: (name, id) => {
            assert.equal(afterFirstRead, false, 'business scan reread a live row after snapshot capture');
            return f.read(name, id);
          } } };
          const { result, reads } = await scanFromSnapshot(snapshotContext, s.mapping, data, manifest, expiresAt + 1, trade => {
            assert.equal(trade._id, tradeId);
            assert.equal(Boolean(trade.supplementDecisionAdmissionId), index === 1);
            afterFirstRead = true;
          });
          assert.equal(result.status, 'deferred');
          assert.deepEqual(reads, index === 0
            ? [ctx.trades, ctx.tables.qualifications, ctx.tables.qualifications, ctx.settlements,
              ctx.fees, ctx.stages, s.mapping.commissions, s.mapping.objections, ctx.fees, 'synthetic_fr97_trade_order']
            : [ctx.trades, ctx.tables.qualifications, ctx.tables.qualifications, ctx.settlements]);
          assert.equal(f.calls.length, sdkCalls);
          assert.deepEqual(f.businessState(), before);
          return result;
        }, ledger.clock());
        assert.deepEqual(proof.grant, grant);
        singleRequestScans.push(grant.request.requestId);
        return lostScanReply && index === 1 ? undefined : proof;
      });
      if (!lostScanReply || index === 0) return scan();
      await assert.rejects(scan(), /scan outcome unconfirmed/);
      await assert.rejects(scan(), /scan already consumed/);
      return { status: 'unknown' };
    };
    overlapAuthority.checkReads = () => {
      assert.deepEqual(singleRequestScans, ['B1', 'B2']);
      assert.throws(() => model.admit(scheduler, finalScan), /terminal outcome pending/);
    };
  }
  const barriers = (revoked || lateScan ? [] : triple ? [1, 2] : [committed ? 2 : 1]).map(index => ({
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
    const scan = b('B' + index, (lostScanReply || hostScanFault) && index === 2 ? 'unknown' : 'deferred');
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
        if (hostScan && index === 2 && mode.includes(' stop ')) assert.equal(anchor.stop(window, head.generation), true);
        if (hostScan && index === 2 && mode.includes(' revoke ')) anchor.revoke('scheduler');
        if (checkOverlap) {
          const { model, probes, scheduler, permit } = overlapAuthority;
          const probe = probes[index - 1];
          assert.equal(probe.request.requestId, scan.id);
          assert.deepEqual(model.select('permit'), [permit]);
          assert.deepEqual(model.select('settled'), []);
          assert.equal(model.counts.firstSends, 1);
          assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
          assert.equal(f.read(ctx.settlements, tradeId).serviceFen, 1010);
          assert.equal(f.all(s.mapping.commissions).length, 0);
          if (index === 1) assert.equal(f.read('synthetic_fr97_trade_order', tradeId).through, expiresAt - 1);
          const before = f.businessState();
          const calls = f.calls.length;
          assert.throws(() => model.issue(scheduler, probe), /terminal outcome pending/);
          assert.deepEqual(model.select('permit'), [permit]);
          assert.equal(f.calls.length, calls);
          assert.deepEqual(f.businessState(), before);
          blocked.push(scan.id);
          return { status: 'blocked-before-business' };
        }
        const result = scansDuringDecision ? await overlapAuthority.scan(overlapAuthority.probes[index - 1], invoke) : await invoke();
        if (scansDuringDecision) {
          assert.deepEqual(overlapAuthority.model.select('permit'), [overlapAuthority.permit]);
        }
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
  if (gated && mode.includes('stop')) {
    const duringSend = mode.includes('during send');
    anchor.failStop = mode.includes('failed stop') || duringSend;
    anchor.loseStopAck = !anchor.failStop;
    const publish = requests => publishEvidence({ ...evidence, charges: { ...evidence.charges, requests } });
    if (duringSend) {
      const headroom = 248 - ledger.entry.allowance;
      publish(headroom);
      await assert.rejects(confirmation.runTrial([a], () => {
        publish(headroom + 1);
        return a.invoke();
      }), /ENTRY/);
      assert.deepEqual(anchor.counts, { reads: 3, guarded: 2, writes: 2, stops: 1, comparisons: 2 });
      assert.deepEqual(singleTrade.readLedger(directory, anchor).pending.map(item => item.sdk), [128]);
    } else {
      publish(249 - ledger.entry.allowance);
      await assert.rejects(confirmation.runTrial([a], () => assert.fail()), /CONTROL|acknowledgement lost/);
      assert.deepEqual(anchor.counts, { reads: 1, guarded: 1, writes: 1, stops: 1, comparisons: 1 });
    }
    const counts = { ...anchor.counts };
    await assert.rejects(recovery.runTrial([a], () => assert.fail()), /CONTROL/);
    await assert.rejects(ledger.entry.run(() => assert.fail()), /ENTRY/);
    assert.deepEqual(anchor.counts, counts);
    assert.equal(anchor.read(window).head.stopped, !anchor.failStop);
    assert.equal(f.calls.length, offset);
    return;
  }
  if (capacityCase) {
    const initialHead = head;
    // Each legacy boundary sample is an independent synthetic control response.
    const sampleControl = () => {
      head = initialHead;
      directory = ledger.directory = mkdtempSync(join(tmpdir(), 'fr00-122-sample-'));
      anchor = ledger.anchor = controlledAnchor();
      singleTrade.createRowLedger(directory, now - 1, tradeId, anchor, guard, window);
      publishEvidence(evidence);
      return s.bindSupplement(manifest, ledger);
    };
    if (controlledCase) {
      const before = singleTrade.readLedger(directory, anchor).hash;
      const controlled = { from: 3_000_000, through: 5_700_000 };
      const snapshot = { ...evidence, cutoff: now - 20_000, occupiedStarts: [3_000_000, 3_000_000],
        cleanupFrom: 3_900_000, cleanupThrough: 4_800_000, tailThrough: window.through,
        additionalWindows: [controlled, { from: 4_200_000, through: 4_800_000 }] };
      let target = s.bindSupplement(manifest, ledger);
      const run = host => host.runTrial([a], () => s.send('fee', request, applicant, host));
      publishEvidence({ ...snapshot, validUntil: now });
      await assert.rejects(run(target), /CAPACITY_EVIDENCE/);
      publishEvidence({ ...snapshot, additionalWindows: [...snapshot.additionalWindows,
        { from: 6_000_000, through: 6_000_001 }] });
      await assert.rejects(run(target), /PG_SEGMENTS/);
      target = sampleControl();
      const rebound = s.bindSupplement(manifest, ledger);
      publishEvidence(undefined);
      await assert.rejects(run(rebound), /CAPACITY_EVIDENCE/);
      publishEvidence({ ...snapshot, occupiedStarts: [2_700_000, ...snapshot.occupiedStarts] });
      await assert.rejects(run(rebound), /PG_SEGMENTS/);
      await assert.rejects(run(rebound), /CONTROL/);
      target = sampleControl();
      for (const change of [{ batchId: 'new-batch' }, { environmentId: 'other-env' }, { instanceId: 'other-pg' },
        { buildDigest: 'a'.repeat(64) }, { from: window.from + 1 }, { through: window.through - 1 }]) {
        publishEvidence({ ...snapshot, window: { ...window, ...change } });
        await assert.rejects(run(target), /BILLING_WINDOW/);
      }
      publishEvidence({ ...snapshot, window: undefined });
      await assert.rejects(run(target), /BILLING_WINDOW/);
      publishEvidence({ ...snapshot, tailThrough: window.through + 1 });
      await assert.rejects(run(target), /BILLING_WINDOW/);
      publishEvidence({ ...snapshot, validUntil: now + 1, businessThrough: now + 10_001 });
      const clock = ledger.clock;
      ledger.clock = () => now++;
      target = s.bindSupplement(manifest, ledger);
      await assert.rejects(run(target), /CAPACITY_EVIDENCE/);
      ledger.clock = clock;
      now = evidence.reconciledThrough;
      target = s.bindSupplement(manifest, ledger);
      assert.equal(f.calls.length, offset);
      assert.equal(singleTrade.readLedger(directory, anchor).hash, before);
      publishEvidence(snapshot);
      const outcome = await target.runTrial([a], () => {
        // Evidence was valid at admission. Reading it just before sending consumes the remaining slack.
        now += 1;
        return s.send('fee', request, applicant, target);
      });
      assert.equal(outcome[0].value, 'unknown');
      assert.equal(f.calls.length, offset);
      const restored = singleTrade.readLedger(directory, anchor);
      assert.equal(restored.cutoff, snapshot.cutoff);
      assert.deepEqual(restored.occupiedStarts, [3_000_000]);
      assert.deepEqual(restored.window, window);
      return;
    }
    const inTen = { ...evidence, cutoff: now - 20_000, occupiedStarts: [...evidence.occupiedStarts, 3_000_000, 3_000_000] };
    const target = s.bindSupplement(manifest, ledger);
    const run = async (host, invoke = () => s.send('fee', request, applicant, host)) => host.runTrial([a], invoke);
    if (mode.includes('snapshot recovery') || mode.includes('low balance') || mode.includes('lost control') ||
        mode.includes('failed stop') || mode.includes('version during send') || mode.includes('eleventh segment')) {
      const { capacityGuard } = require('../../tools/fr00-117-repair-capacity.cjs');
      const { controlledCapacity } = require('../../tools/fr00-121-repair-control.cjs');
      const verify = capacityGuard(tradeId);
      const preflight = id => singleTrade.runSynthetic(directory, ledger.clock, [{ id, tradeId, kind: 'read', phase: 0 }],
        async (_, send) => {
          await send('read', async () => {});
          return 'known';
        }, anchor, guard, (bound, at, cutoff, occupied, prior, sending, authority) =>
          controlledCapacity(control, verify, authority, at, bound, ledger.clock, cutoff, occupied, prior, sending));
      const publish = snapshot => {
        head = { ...head, snapshot };
        publishEvidence({ ...inTen, snapshot });
      };
      publish(evidence.snapshot);
      assert.equal((await preflight('pre1'))[0].value, 'known');
      const next = { ...head.snapshot, version: 2, balance: 28_000_000, adjustment: 2_000_000, proof: 'synthetic-v2' };
      const reject = async reason => {
        const before = singleTrade.readLedger(directory, anchor);
        const rebound = s.bindSupplement(manifest, ledger);
        const reads = anchor.counts.reads;
        await assert.rejects(run(rebound, () => assert.fail('unexpected admission')), reason);
        assert.equal(anchor.counts.reads - reads, reason.source === 'CONTROL' && anchor.counts.stops ? 0 : 1);
        assert.equal(singleTrade.readLedger(directory, anchor).hash, before.hash);
        assert.equal(f.calls.length, offset);
      };
      const restart = reason => {
        const child = require('node:child_process').spawnSync(process.execPath, ['-e', `
          const assert = require('node:assert/strict');
          const { singleTrade } = require(process.argv[1]);
          const anchor = require(process.argv[2]).controlledAnchor(process.argv[3]);
          const { buildSync } = require('esbuild');
          const { outputFiles } = buildSync({ entryPoints: [process.argv[4]], bundle: true, write: false, platform: 'node', format: 'cjs' });
          const local = { exports: {} };
          new Function('module', 'require', outputFiles[0].text)(local, require);
          const { directory, rows, manifest, mapping, request, reason, now } = JSON.parse(process.argv[5]);
          const state = singleTrade.readLedger(directory, anchor);
          assert.equal(state.snapshot.version, 2);
          assert.equal(state.snapshot.balance, 28_000_000);
          const control = { stop: (bound, generation) => anchor.stop(bound, generation) };
          anchor.failStop = reason === 'FAILED_STOP';
          const host = local.exports.singleTradeHost({ startTransaction: () => assert.fail() }, manifest,
            state.window.environmentId, { directory, rows, anchor, control, clock: () => now }, mapping);
          const run = host.runTrial([request], () => assert.fail());
          assert.rejects(run, new RegExp(reason === 'FAILED_STOP' ? 'CONTROL' : reason)).then(() => {
            assert.equal(anchor.counts.guarded, 1);
            assert.equal(anchor.counts.stops, reason === 'FAILED_STOP' ? 1 : 0);
            assert.equal(singleTrade.readLedger(directory, anchor).hash, state.hash);
          }).catch(error => { console.error(error); process.exitCode = 1; });
        `, require.resolve('../../tools/fr00-99-repair-budget.cjs'), require.resolve('./fr00-114-anchor.cjs'),
          anchor.directory, require.resolve('../../tools/fr00-25-release/single-trade-host.ts'),
          JSON.stringify({ directory, rows: ledger.rows, manifest, mapping: { ...s.mapping, ...ledger.rows.names },
            request: a, reason, now })]);
        assert.equal(child.status, 0, child.stderr.toString());
      };
      if (mode.includes('version during send')) {
        const outcome = await run(target, () => {
          publish(next);
          return s.send('fee', request, applicant, target);
        });
        assert.equal(outcome[0].value, 'unknown');
        head = anchor.read(window).head;
        assert.equal(head.stopped, true);
        const frozen = singleTrade.readLedger(directory, anchor);
        assert.equal(frozen.frozen, true);
        assert.equal(frozen.snapshot.version, 1);
        await reject(/CONTROL/);
        return;
      }
      publish(next);
      assert.equal((await preflight('pre2'))[0].value, 'known');
      assert.deepEqual(singleTrade.readLedger(directory, anchor).snapshot, next);
      if (mode.includes('snapshot recovery')) {
        publishEvidence({ ...inTen, snapshot: evidence.snapshot });
        await reject(/SNAPSHOT/);
        publish(evidence.snapshot);
        await reject(/SNAPSHOT/);
        restart('SNAPSHOT');
        publish({ ...next, version: 3, proof: 'v3', balance: 29_000_000 });
        restart('SNAPSHOT');
        for (const invalid of [evidence.snapshot, { ...next, balance: 29_000_000 }, { ...next, pending: 1 },
          { ...next, version: 3, proof: undefined }, { ...next, version: 3, proof: 'v3', balance: 29_000_000 },
          { ...next, version: 3, proof: 'v3', adjustment: 0, pending: 0 },
          { ...next, version: 4, proof: 'v4', adjustment: 0 }]) {
          publish(invalid);
          await reject(/SNAPSHOT/);
        }
        publish(next);
        head = { ...head, generation: 2 };
        publishEvidence({ ...inTen, snapshot: next });
        await reject(/SNAPSHOT/);
        return;
      }
      if (mode.includes('lost control')) {
        head = undefined;
        publishEvidence(inTen);
        await reject(/CONTROL/);
        return;
      }
      if (mode.includes('failed stop') || mode.includes('lost stop acknowledgement')) {
        anchor.failStop = mode.includes('failed stop');
        anchor.loseStopAck = !anchor.failStop;
        head = { ...head, occupiedStarts: [0] };
        publishEvidence({ ...inTen, snapshot: next });
        const failed = s.bindSupplement(manifest, ledger);
        const before = { ...anchor.counts };
        await assert.rejects(run(failed, () => assert.fail()), /CONTROL|acknowledgement lost/);
        await assert.rejects(run(failed, () => assert.fail()), /CONTROL/);
        await assert.rejects(run(s.bindSupplement(manifest, ledger), () => assert.fail()), /CONTROL/);
        assert.equal(anchor.counts.reads, before.reads + 1);
        assert.equal(anchor.counts.stops, 1);
        assert.equal(anchor.counts.writes, before.writes);
        assert.equal(anchor.read(window).head.stopped, !anchor.failStop);
        restart(anchor.failStop ? 'FAILED_STOP' : 'CONTROL');
        assert.equal(f.calls.length, offset);
        return;
      }
      if (mode.includes('low balance')) {
        publish({ ...next, version: 3, proof: 'v3', balance: 20_299_999, adjustment: 7_700_001 });
        await reject(/BALANCE/);
      } else {
        head = { ...head, occupiedStarts: [0] };
        publishEvidence({ ...inTen, snapshot: next });
        await reject(/PG_SEGMENTS/);
      }
      head = anchor.read(window).head;
      assert.equal(head.generation, 2);
      assert.equal(head.stopped, true);
      await reject(/CONTROL/);
      restart('CONTROL');
      return;
    }
    if (mode === 'trial native capacity loss after start SDK guard') {
      publishEvidence(inTen);
      f.guardRequests(async (params, stub) => {
        assert.equal(params.action, 'database.startTransaction');
        publishEvidence(undefined);
        return stub();
      });
      const outcome = await run(target);
      assert.equal(outcome[0].value, 'unknown');
      assert.deepEqual(f.calls.slice(offset).map(call => call.action), ['database.startTransaction']);
      const stopped = singleTrade.readLedger(directory, anchor);
      assert.equal(stopped.frozen, true);
      assert.equal(stopped.entries[0].sdk, 128);
      return;
    }
    const initial = singleTrade.readLedger(directory, anchor).hash;
    const blocked = [
      [{ ...inTen, businessThrough: 3_300_000, cleanupFrom: 3_300_000, cleanupThrough: 3_300_010, tailThrough: 3_300_020 }, /PG_SEGMENTS/],
      [{ ...inTen, cleanupThrough: 3_300_000, tailThrough: 3_300_010 }, /PG_SEGMENTS/],
      [{ ...inTen, additionalWindows: [{ from: 3_300_000, through: 3_300_010 }] }, /PG_SEGMENTS/],
      [{ ...inTen, charges: { ...evidence.charges, requests: 249 } }, /EXTRA_COST/],
      [{ ...inTen, charges: { ...evidence.charges, miniProgramCalls: 4, requests: 245 } }, /EXTRA_COST/],
      [{ ...inTen, charges: { ...evidence.charges, otherPoints: 2.48521 } }, /EXTRA_COST/],
      [{ ...inTen, references: { ...evidence.references, independentDigest: undefined } }, /CAPACITY_EVIDENCE/],
      [{ ...inTen, charges: { ...evidence.charges, otherPoints: undefined } }, /EXTRA_COST/],
      [{ ...inTen, segmentOrigin: 1 }, /CAPACITY_EVIDENCE/],
      [{ ...inTen, validUntil: now }, /CAPACITY_EVIDENCE/],
      [{ ...inTen, reconciledThrough: inTen.cutoff }, /CAPACITY_EVIDENCE/],
      [undefined, /CAPACITY_EVIDENCE/],
    ];
    for (const [sample, reason] of blocked) {
      const host = sampleControl();
      publishEvidence(sample);
      await assert.rejects(run(host, () => assert.fail('must not invoke')), reason);
      assert.equal(f.calls.length, offset);
      assert.equal(singleTrade.readLedger(directory, anchor).hash, initial);
    }
    const rebound = sampleControl();
    publishEvidence({ ...inTen, occupiedStarts: [...inTen.occupiedStarts, 0] });
    await assert.rejects(run(rebound), /PG_SEGMENTS/);
    const admitted = sampleControl();
    publishEvidence({ ...inTen, occupiedStarts: undefined });
    await assert.rejects(run(s.bindSupplement(manifest, ledger)), /CAPACITY_EVIDENCE/);
    assert.equal(f.calls.length, offset);
    assert.equal(singleTrade.readLedger(directory, anchor).hash, initial);
    // Even after admission, a changed upper bound stops the first SDK transmission.
    publishEvidence(inTen);
    const outcome = await run(admitted, () => {
      publishEvidence({ ...inTen, occupiedStarts: [], cleanupThrough: 3_300_000 });
      return s.send('fee', request, applicant, admitted);
    });
    assert.equal(outcome[0].value, 'unknown');
    assert.equal(f.calls.length, offset);
    const stopped = singleTrade.readLedger(directory, anchor);
    assert.equal(stopped.frozen, true);
    assert.equal(stopped.entries[0].sdk, 128);
    await assert.rejects(run(admitted, () => assert.fail('frozen')), /CONTROL/);
    assert.equal(f.calls.length, offset);
    return;
  }
  if (mode === 'trial native configuration SDK guard') {
    for (const decisionDigest of [undefined, '', 'a'.repeat(63), 'G'.repeat(64)]) {
      assert.throws(() => s.bindSupplement({ ...manifest, decisionDigest }, ledger), /decision digest/);
    }
    const changedDecision = s.bindSupplement({ ...manifest, decisionDigest: 'a'.repeat(64) }, ledger);
    await assert.rejects(changedDecision.runTrial([a], assert.fail), /row manifest mismatch/);
    assert.throws(() => s.bindSupplement(manifest, { ...ledger, rows: undefined }), /ROWS_REQUIRED/);
    assert.throws(() => s.bindSupplement(undefined, ledger), /INVALID_CONFIGURATION/);
    assert.throws(() => s.bindSupplement(manifest, { ...ledger, rows: { ...ledger.rows, fixtures: [...initialKeys, 'new/id'] } }));
    const changed = { ...ledger.rows, fixtures: [...initialKeys].map(key => key.startsWith(ctx.termsCollection + '/') ? 'other/id' : key) };
    const alternate = s.bindSupplement(manifest, { ...ledger, rows: changed });
    await assert.rejects(alternate.runTrial([a], () => assert.fail()), /row manifest mismatch/);
    const old = { ...ledger, directory: mkdtempSync(join(tmpdir(), 'fr00-116-old-')), anchor: syntheticAnchor() };
    singleTrade.createLedger(old.directory, 0, tradeId, old.anchor);
    await assert.rejects(s.bindSupplement(manifest, old).runTrial([a], () => assert.fail()), /row manifest mismatch/);
    const oldRows = { ...ledger, directory: mkdtempSync(join(tmpdir(), 'fr00-120-old-')), anchor: syntheticAnchor() };
    singleTrade.createRowLedger(oldRows.directory, 0, tradeId, oldRows.anchor, guard);
    assert.equal(singleTrade.readLedger(oldRows.directory, oldRows.anchor).window, undefined);
    await assert.rejects(s.bindSupplement(manifest, oldRows).runTrial([a], () => assert.fail()), /BILLING_WINDOW/);
    await assert.rejects(singleTrade.runSynthetic(directory, ledger.clock, [a], () => assert.fail(), anchor, guard), /BILLING_WINDOW/);
    await assert.rejects(singleTrade.runSynthetic(directory, ledger.clock, [a], () => assert.fail(), anchor), /row manifest mismatch/);
    assert.equal(f.calls.length, offset);
    return;
  }
  if (native && mode.includes('limit')) {
    const id = mode.split(' ')[2];
    const fee = { ...ctx.fee, async readSettlement(tx, key) {
      for (let i = 0; i < 32; i++) await ctx.fee.readSettlement(tx, key);
      return ctx.fee.readSettlement(tx, key);
    } };
    other = s.bindSupplement(manifest, ledger, { fee });
    const request = b(id, 'unknown');
    assert.deepEqual(await run([request]), ['unknown']);
    const sent = f.calls.slice(offset);
    assert.equal(sent.length, id === 'B3' ? 32 : 16);
    assert.equal(sent.at(-1).action, 'database.abortTransaction');
    assert.equal(sent.some(call => /insert|modify/.test(call.action)), false);
    assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
    assert.deepEqual(f.snapshotKeys(), initialKeys);
    return;
  }
  if (lateScan) {
    // Preserve the 20-row starting manifest and deliberately deliver a late
    // scan to the native row guard after the fixture's decision has committed.
    assert.equal((await s.send('fee', request, applicant)).status, 'succeeded');
    f.setClock(expiresAt + 1);
    assert.equal(f.read(ctx.settlements, tradeId).serviceFen, 2010);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    const id = mode.split(' ')[4];
    const before = f.businessState();
    const scanStart = f.calls.length;
    assert.deepEqual(await run([b(id, 'unknown')]), ['unknown']);
    const sent = f.calls.slice(scanStart);
    assert.ok(sent.some(call => call.action === 'database.getDocument' && call.name === s.mapping.commissions));
    assert.equal(sent.at(-1).action, 'database.abortTransaction');
    assert.equal(sent.some(call => /insert|modify|delete/.test(call.action)), false);
    assert.deepEqual(f.businessState(), before);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
    await assert.rejects(other.runTrial([b('B3', 'succeeded')], () => assert.fail()), /unknown outcome/);
    assert.equal(f.calls.length, scanStart + sent.length);
    return;
  }
  if (native && mode.includes('denied')) {
    const id = mode.split(' ')[2];
    const admission = [...guard.approved()].find(key => key.startsWith(s.mapping.admissions + '/') && !initialKeys.has(key)).split('/')[1];
    const fee = { ...ctx.fee, async readSettlement(tx, key) {
      const admissions = tx.collection(s.mapping.admissions);
      const trade = tx.collection(ctx.trades).doc(tradeId);
      const writes = {
        duplicate: async () => { await admissions.add({ _id: admission }); await admissions.add({ _id: admission }); },
        foreign: () => admissions.add({ _id: 'other' }),
        batch: () => admissions.add([{ _id: admission }]),
        update: () => tx.collection(ctx.trades).doc('other').update({ state: 'ended' }),
        upsert: () => trade.update({ upsert: true }),
        set: () => trade.set({}),
        remove: () => trade.remove(),
        B1: () => admissions.add({ _id: admission }),
        B2: () => trade.update({ state: 'ended' }),
      };
      await writes[id]();
      return ctx.fee.readSettlement(tx, key);
    } };
    const target = s.bindSupplement(manifest, ledger, { fee });
    const denied = id.startsWith('B') ? b(id, 'unknown') :
      { ...a, expected: 'unknown', invoke: () => s.send('fee', request, applicant, target) };
    other = target;
    assert.deepEqual(await run([denied]), ['unknown']);
    const sent = f.calls.slice(offset);
    assert.equal(sent.at(-1).action, 'database.abortTransaction');
    assert.equal(sent.filter(call => call.name === s.mapping.admissions && call.action === 'database.insertDocument').length,
      id === 'duplicate' ? 1 : 0);
    assert.equal(sent.some(call => call.name === ctx.trades && call.action !== 'database.getDocument'), false);
    assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
    const restart = s.bindSupplement(manifest, ledger);
    for (const retry of [denied, { ...denied, id: 'retry' }, b('B3', 'succeeded')]) {
      await assert.rejects(restart.runTrial([retry], () => assert.fail()), /unknown outcome/);
    }
    assert.throws(() => restart.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
    assert.equal(f.calls.length, offset + sent.length);
    return;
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
      const anchor = require(process.argv[4]).controlledAnchor(process.argv[5]);
      const snapshot = JSON.parse(process.argv[6]);
      const verify = require(process.argv[7]).capacityGuard(snapshot.tradeId);
      const rows = singleTrade.readLedger(process.argv[2], anchor).rows;
      singleTrade.runSynthetic(process.argv[2], () => 1, JSON.parse(process.argv[3]), () => process.exit(0), anchor, rows,
        (window, at, cutoff, occupied) => ({ ...verify(snapshot, at, window, at, cutoff, occupied),
          snapshot: snapshot.snapshot, checkedAt: at }));
    `, script, directory, JSON.stringify(batch), require.resolve('./fr00-114-anchor.cjs'), anchor.directory,
    JSON.stringify(evidence), require.resolve('../../tools/fr00-117-repair-capacity.cjs')]);
    assert.equal(child.status, 0, child.stderr.toString());
    assert.deepEqual(singleTrade.readLedger(directory, anchor).pending.map(item => item.id), [a.id, 'B1', 'B2']);
    const restart = s.bindSupplement(manifest, ledger);
    for (const attempts of [batch, [{ ...a, id: 'retry' }], [b('B3', 'succeeded')], [{ id: 'R', tradeId, phase: 2, kind: 'read',
      original: { id: a.id, ...a.original } }]]) {
      await assert.rejects(restart.runTrial(attempts, () => assert.fail()), /unresolved reservation/);
    }
    assert.throws(() => restart.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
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
  if (mode.includes('limit') && !native) {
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
  if (overlapAuthority) {
    const invoke = a.invoke;
    a.invoke = () => {
      overlapAuthority.model.send(overlapAuthority.permit);
      return invoke();
    };
  }
  if (checkOverlap) {
    for (const scan of scans) scan.expected = 'blocked-before-business';
    await run([a, ...scans]);
    assert.deepEqual(blocked, ['B1', 'B2']);
    assert.deepEqual([...new Set(trace.map(([id]) => id))], [a.id]);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    assert.equal(f.read(ctx.settlements, tradeId).serviceFen, 2010);
    assert.equal(f.all(s.mapping.admissions).find(row => row.requestId === a.id).state, 'processed');
    // The original ledger only drives the two barriers. Its local completion cannot settle B-1.
    const { model, scheduler, finalScan } = overlapAuthority;
    assert.deepEqual(model.select('settled'), []);
    assert.throws(() => model.admit(scheduler, finalScan), /terminal outcome pending/);
    return;
  }
  assert.deepEqual(await run([a, ...scans]),
    [unknown ? 'unknown' : 'known', ...scans.map(scan => scan.expected === 'unknown' ? 'unknown' : 'known')]);
  assert.equal(f.all(s.mapping.commissions).length, 0);
  assert.equal(f.read(fees, data.next.feeVersionId).state, revoked ? 'pending' : 'effective');
  assert.equal(f.read(ctx.settlements, tradeId).serviceFen, revoked ? 1010 : 2010);
  const admission = f.all(s.mapping.admissions).find(row => row.requestId === request.requestId);
  assert.equal(admission.state, revoked ? 'received' : 'processed');
  if (trial && !revoked) assert.equal(f.read(collections.idempotency, admission._id).digest, manifest.decisionDigest);
  if (hostScan) {
    const { frozen, unknownIds } = singleTrade.readLedger(directory, anchor);
    assert.equal(frozen, hostScanFault);
    assert.deepEqual(unknownIds, hostScanFault ? ['B2'] : []);
    assert.deepEqual(dispatches, secondBinding ? ['B1', 'B2'] : ['B1']);
    assert.throws(() => confirmation.assertTrialCleanup(assert.fail), /cleanup blocked/);
    if (hostScanFault) {
      await assert.rejects(run([b('B3', 'succeeded')]), /REPAIR_TRIAL_SCAN_CONTINUATION/);
      assert.equal(f.all(s.mapping.commissions).length, 0);
      if (secondBinding) {
        const before = singleTrade.readLedger(directory, anchor);
        const rebound = s.bindSupplement(manifest, { ...ledger, anchor: controlledAnchor(anchor.directory) });
        assert.deepEqual(rebound.lookupScan('B2', { ...secondBinding, feeId: 'wrong' }, reader), { status: 'unknown' });
        assert.deepEqual(rebound.lookupScan('B2', secondBinding, {}), { status: 'unknown' });
        assert.deepEqual(rebound.lookupScan('B2', secondBinding, reader), { binding: secondBinding, status: 'deferred' });
        if (mode.includes(' lost ')) {
          const output = execFileSync(process.execPath, [join(__dirname, 'fr00-134-scan-recovery-worker.cjs')], {
            encoding: 'utf8', timeout: 10_000,
            input: JSON.stringify({ directory, authority: anchor.directory, receipts: receiptStore.directory,
              rows: ledger.rows, manifest, mapping: { admissions: s.mapping.admissions, commissions: s.mapping.commissions,
                idempotency: collections.idempotency, outbox: ctx.outbox, controls: ctx.tables.controls },
              binding: secondBinding }),
          });
          assert.deepEqual(JSON.parse(output), { binding: secondBinding, status: 'deferred' });
        }
        assert.deepEqual(singleTrade.readLedger(directory, anchor), before);
      }
    } else {
      await assert.rejects(run([b('B3', 'succeeded')]), /REPAIR_TRIAL_SCAN_CONTINUATION/);
      const reopenedWithoutScanPorts = s.bindSupplement(manifest, { ...ledger, localScan: undefined });
      await assert.rejects(reopenedWithoutScanPorts.runTrial([b('B3', 'succeeded')], assert.fail),
        /bound scan configuration required/);
      independentDecision = true;
      const wrongGeneration = s.bindSupplement(manifest, { ...ledger,
        localScan: { ...ledger.localScan, generation: ledger.localScan.generation + 1 } });
      await assert.rejects(wrongGeneration.runTrial([b('B3', 'succeeded')], assert.fail), /bound scan configuration required/);
      assert.deepEqual(await run([b('B3', 'succeeded')]), ['known']);
      assert.equal(f.all(s.mapping.commissions).length, 1);
      assert.equal(f.all(s.mapping.commissions)[0].basisFen, 2010);
      assert.equal(f.all(s.mapping.commissions)[0].commissionFen, 101);
      assert.equal(f.calls.length - offset, 130);
      assert.throws(() => reopenedWithoutScanPorts.assertTrialCleanup(assert.fail), /cleanup blocked/);
    }
    return;
  }
  if (lostScanReply) {
    const { model, scheduler, permit, finalScan } = overlapAuthority;
    overlapAuthority.checkReads();
    assert.equal(model.select('scan-deferred').length, 1);
    const original = model.select('scan-start').at(-1);
    model.bind({ fresh: true, isolatedExecutor: true });
    assert.deepEqual(model.lookupScan({ subject: scheduler.subject, role: 'R', approved: true }, original),
      { type: 'scan-result', grant: original, status: 'deferred' });
    assert.throws(() => model.settle(model.deliver(permit)), /overlap scans incomplete/);
    assert.throws(() => model.admit(scheduler, finalScan), /terminal outcome pending/);
    const ledgerState = singleTrade.readLedger(directory, anchor);
    assert.equal(ledgerState.frozen, true);
    assert.deepEqual(ledgerState.unknownIds, ['B2']);
    const calls = f.calls.length;
    await assert.rejects(run([b('B3', 'succeeded')]), /unknown outcome/);
    assert.equal(f.calls.length, calls);
    assert.equal(f.all(s.mapping.commissions).length, 0);
    return;
  }
  if (revoked) assert.equal(f.read(ctx.trades, tradeId).supplementDecisionAdmissionId, admission._id);
  if (unknown) {
    if (!gated) await assert.rejects(run([b('B3', 'succeeded')]), /unknown outcome/);
    assert.deepEqual(singleTrade.readLedger(directory, anchor).unknownIds, [a.id]);
    if (bounded) assert.deepEqual(f.snapshotKeys(), new Set([...initialKeys, ...guard.attempted()]));
    if (native) recovery = s.bindSupplement(manifest, ledger);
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
    if (native) other = s.bindSupplement(manifest, ledger);
    const final = b('B3', 'succeeded');
    if (scansDuringDecision) {
      const { model, scheduler, permit, finalScan } = overlapAuthority;
      overlapAuthority.checkReads();
      // Independent confirmation is a separate synthetic input. The gateway reply alone cannot release B3.
      model.settle(model.deliver(permit));
      const admission = model.admit(scheduler, finalScan);
      const grant = model.issue(scheduler, admission);
      const invoke = final.invoke;
      final.invoke = () => {
        model.send(grant);
        return invoke();
      };
      assert.deepEqual(await run([final]), ['known']);
      model.settle(model.deliver(grant));
      assert.throws(() => model.issue(scheduler, admission), /permit already consumed/);
      assert.deepEqual(model.select('permit').map(row => row.request.requestId), [a.id, 'B3']);
      assert.equal(f.all(s.mapping.commissions)[0].basisFen, 2010);
    } else {
      assert.deepEqual(await run([final]), ['known']);
    }
    if (mode === 'trial contention SDK guard') {
      const restart = s.bindSupplement(manifest, ledger);
      await assert.rejects(restart.runTrial([b('B3', 'succeeded')], () => assert.fail()), /duplicate id|phase exhausted/);
    }
    if (mode === 'trial replay SDK guard' || bounded || (native && !gated)) {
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
        manifestId: guard.digest, keys: [...f.snapshotKeys()], outcomes: ['succeeded', 'deferred', 'deferred', 'succeeded'],
      });
      assert.equal(restart.assertTrialCleanup(verify), anchor.read());
      if (native) {
        const keys = [...f.snapshotKeys()];
        for (const invalid of [keys.slice(1), [...keys, 'extra/id'], [...keys.slice(1), keys[1]], [...keys.slice(1), 'other/id']]) {
          assert.throws(() => restart.assertTrialCleanup(state => ({ ...verify(state), keys: invalid })), /row (count|key) mismatch/);
        }
        assert.throws(() => restart.assertTrialCleanup(state => ({ ...verify(state), manifestId: 'wrong' })), /cleanup manifest mismatch/);
      }
      if (bounded) guard.assertCleanupKeys([...f.snapshotKeys()]);
    }
    assert.equal(f.all(s.mapping.commissions).length, 1);
    assert.equal(f.all(s.mapping.commissions)[0]._id, tradeId);
    assert.equal(f.all(s.mapping.commissions)[0].commissionFen, 101);
  }
  assert.deepEqual(sequence, [...scans.map(scan => scan.id), a.id, unknown ? 'R' : 'B3']);
  assert.equal(singleTrade.readLedger(directory, anchor).frozen, unknown);
  if (native) {
    const calls = f.calls.slice(offset);
    const state = singleTrade.readLedger(directory, anchor);
    assert.equal(calls.length, unknown ? 132 : 148);
    // Two successful reservations, plus deliberate preflight rejections in this fixture.
    assert.equal(anchor.counts.guarded, calls.length + 2 + (gated ? 0 : unknown ? 1 : 4));
    assert.equal(anchor.counts.stops, 0);
    assert.deepEqual(state.entries.map(item => item.sdk), [128, 16, 16, unknown ? 16 : 32]);
    assert.equal(state.attempted.length, unknown ? 4 : 5);
    assert.deepEqual(new Set(state.attempted), new Set(calls.filter(call => call.action === 'database.insertDocument')
      .map(call => call.name + '/' + JSON.parse(call.params.data[0])._id)));
    assert.ok(calls.filter(call => call.action === 'database.modifyDocument').every(call => call.params.upsert === false));
    if (unknown) assert.throws(() => recovery.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
    else assert.deepEqual(f.snapshotKeys(), guard.approved());
    if (gated) {
      const counts = { ...anchor.counts };
      ledger.entry.close();
      await assert.rejects(other.runTrial([a], () => assert.fail()), /ENTRY/);
      assert.throws(() => confirmation.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
      assert.deepEqual(anchor.counts, counts);
      const review = () => singleTrade.assertCleanup(directory, anchor, state => ({
        ...state, approved: true, stopped: true, proofId: 'terminal', manifestId: guard.digest,
        outcomes: ['succeeded', 'deferred', 'deferred', 'succeeded'], keys: [...f.snapshotKeys()],
      }), guard);
      if (unknown) assert.throws(review, /cleanup blocked/);
      else assert.equal(review(), state.hash);
      assert.equal(anchor.counts.reads, counts.reads + 1);
      assert.equal(f.calls.length - offset, calls.length);
      return;
    }
    const child = require('node:child_process').spawnSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict');
      const { buildSync } = require('esbuild');
      const { outputFiles } = buildSync({ entryPoints: [process.argv[1]], bundle: true, write: false, platform: 'node', format: 'cjs' });
      const local = { exports: {} };
      new Function('module', 'require', outputFiles[0].text)(local, require);
      const input = JSON.parse(process.argv[2]);
      const anchor = require(process.argv[3]).controlledAnchor(input.anchorDirectory);
      const { singleTrade } = require(process.argv[4]);
      const head = anchor.read(input.evidence.window).head;
      const ledger = { ...input.ledger, anchor, control: { stop: () => assert.fail() }, clock: () => 1 };
      const host = local.exports.singleTradeHost({ startTransaction: () => assert.fail() }, input.manifest,
        input.evidence.window.environmentId, ledger, input.mapping);
      (async () => {
        anchor.publish(head, undefined);
        await assert.rejects(host.runTrial([input.retries[0]], () => assert.fail()), /CAPACITY_EVIDENCE/);
        const before = singleTrade.readLedger(ledger.directory, anchor);
        assert.deepEqual(before.window, input.evidence.window);
        assert.equal(before.cutoff, input.evidence.cutoff);
        assert.deepEqual(before.occupiedStarts, input.evidence.occupiedStarts);
        anchor.publish(head, { ...input.evidence, window: { ...input.evidence.window, batchId: 'reopened' } });
        await assert.rejects(host.runTrial([input.retries[0]], () => assert.fail()), /BILLING_WINDOW/);
        anchor.publish(head, { ...input.evidence, cutoff: input.evidence.cutoff - 1 });
        await assert.rejects(host.runTrial([input.retries[0]], () => assert.fail()), /CAPACITY_EVIDENCE/);
        anchor.publish(head, { ...input.evidence, validUntil: 1 });
        await assert.rejects(host.runTrial([input.retries[0]], () => assert.fail()), /CAPACITY_EVIDENCE/);
        assert.equal(singleTrade.readLedger(ledger.directory, anchor).hash, before.hash);
        anchor.publish(head, input.evidence);
        for (const attempt of input.retries) {
          await assert.rejects(host.runTrial([attempt], () => assert.fail()), input.unknown ? /phase reversed/ : /duplicate id|phase exhausted/);
        }
        if (input.unknown) assert.throws(() => host.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
        else assert.equal(host.assertTrialCleanup(state => ({
          ...state, approved: true, stopped: true, proofId: 'terminal', manifestId: input.digest,
          outcomes: ['succeeded', 'deferred', 'deferred', 'succeeded'], keys: input.keys,
        })), anchor.read());
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `, require.resolve('../../tools/fr00-25-release/single-trade-host.ts'), JSON.stringify({
      ledger, evidence, manifest, anchorDirectory: anchor.directory, mapping: { ...s.mapping, ...ledger.rows.names },
      unknown, retries: [a, { ...a, id: 'retry' }, b('B3', 'succeeded')], keys: [...f.snapshotKeys()], digest: guard.digest,
    }), require.resolve('./fr00-114-anchor.cjs'), require.resolve('../../tools/fr00-99-repair-budget.cjs')]);
    assert.equal(child.status, 0, child.stderr.toString());
    return;
  }
  assert.equal(trace.length, f.calls.length - offset);
  if (bounded) {
    const approved = guard.approved();
    assert.equal(approved.size, 25);
    assert.equal(guard.attempted().size, unknown ? 4 : 5);
    // Four transitions, four entries and test-only reads for state, replay and cleanup assertions.
    assert.equal(anchor.counts.reads, trace.length + (unknown ? 14 : 18));
    if (unknown) assert.throws(() => recovery.assertTrialCleanup(() => assert.fail()), /cleanup blocked/);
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
  assert.deepEqual([count(a.id), count('B1'), count('B2'), count('B3'), count('R')],
    singleRequestScan ? [105, 0, 0, 21, 0] : expectedCounts);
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
