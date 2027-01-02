'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { candidateSupplementFixture, start, hour, until, expiresAt } = require('./fr00-95-supplement.cjs');

const checkpoints = 'synthetic_fr97_checkpoints';
const parked = 'synthetic_fr97_parked';
const views = 'synthetic_fr97_views';
const order = 'synthetic_fr97_trade_order';
const anomalies = 'synthetic_fr97_anomalies';
const compare = (left, right) => left.dueAt - right.dueAt || (left.tradeId < right.tradeId ? -1 : Number(left.tradeId > right.tradeId));

function batchPorts(ctx, mapping) {
  const { f, trades, settlements, fees, readDocument, now } = ctx;
  const sizes = [];
  const put = async (tx, table, id, update) => {
    const prior = await readDocument(tx, table, id);
    const collection = tx.collection(table);
    if (!prior) assert.equal((await collection.add({ _id: id, ...update })).id, id);
    else assert.equal((await collection.doc(id).update(update)).updated, 1);
  };
  const fingerprint = id => createHash('sha256').update(JSON.stringify([f.read(trades, id), f.read(settlements, id),
    f.read(fees, f.read(trades, id)?.pendingFeeId), f.read(mapping.objections, id), f.read(order, id)])).digest('hex');
  const seal = (tradeId, through, pending = false) => f.writeFixtures(async tx => {
    const previous = await readDocument(tx, order, tradeId);
    assert.ok(!previous?.through || previous.through <= through);
    await put(tx, order, tradeId, { tradeId, through, pending, sequence: previous?.sequence ?? 0 });
  });
  return {
    seal, sizes,
    batch: {
      checkpoints, parked,
      ordering: {
        async record(tx, admission) {
          const tradeId = admission.tradeId;
          const prior = await readDocument(tx, order, tradeId);
          assert.ok(!prior?.through || admission.receivedAt > prior.through, 'sealed ingress cannot be backdated');
          const sequence = (prior?.sequence ?? 0) + 1;
          await put(tx, order, tradeId, { tradeId, sequence, lastAdmissionId: admission._id });
          return { sequence };
        },
        coverage: (tx, tradeId) => readDocument(tx, order, tradeId),
      },
      source: {
        async open(tx, at, previousWatermark, discover) {
          const items = [];
          for (const trade of f.all(trades)) {
            const id = trade._id;
            const deferred = f.read(parked, id);
            if (deferred && (['unknown', 'rejected', 'succeeded'].includes(deferred.status)
              || (deferred.status === 'deferred' && deferred.item.sourceRevision === fingerprint(id)))) continue;
            try {
              const item = await discover(id);
              if (item) items.push({ ...item, sourceRevision: fingerprint(id) });
            } catch (error) {
              if (!/^REPAIR_SCAN_(ELIGIBILITY|DEADLINE)_UNCONFIRMED$/.test(error.message)) throw error;
              await put(tx, anomalies, id, { reason: error.message });
            }
          }
          // Durable frozen synthetic query view. The CloudBase request stub has no live change-feed/table query.
          const id = `view-${Number(previousWatermark?.split('-')[1] ?? 0) + 1}`;
          await put(tx, views, id, { at, previousWatermark: previousWatermark ?? null, items: items.sort(compare) });
          return { view: id, watermark: id };
        },
        async page(tx, id, after, limit) {
          sizes.push(limit);
          const { items } = await readDocument(tx, views, id);
          const remaining = items.filter(item => !after || compare(item, after) > 0);
          return { items: remaining.slice(0, limit), more: remaining.length > limit };
        },
        listDueReviews: async (_tx, at, limit) => f.all(parked)
          .filter(item => item.status === 'unknown' && item.retryAt != null && item.retryAt <= at).slice(0, limit),
      },
    },
    current: () => JSON.parse(f.read(checkpoints, 'scan').checkpoint),
    now,
  };
}

async function verifyCandidateBatch(ctx, mode) {
  const { f, applicant, environmentId, fees, trades, settlements, demands, latch } = ctx;
  let host;
  const s = candidateSupplementFixture(ctx, mapping => (host = batchPorts(ctx, mapping)).batch);
  const other = s.bindSupplement();
  const job = (roundSequence, requestId) => ({ source: 'internal-job', scope: 'job.scanDue', objectId: 'scan',
    environmentId, roundId: `round-${roundSequence}`, roundSequence, requestId });
  const scan = (round, request, input = {}, target = other) => target.scanDue('scan', input, job(round, request));
  const cover = async (items, until) => {
    for (const data of items) await host.seal(data.tradeId, until);
  };
  const main = data => f.read(s.mapping.commissions, data.tradeId);

  if (mode.endsWith(' SDK guard')) {
    const { verifySingleTrade } = require('./fr00-110-single-trade.cjs');
    return verifySingleTrade(ctx, s, host, other, mode);
  }

  if (mode === 'host separation') {
    const data = await s.revised('fr109-single');
    const confirmation = data.decide('confirm', data.next.feeVersionId);
    const worker = job(1, 'fr109-worker');
    const singleWorker = s.job(data.tradeId, 'job.formCommission');
    f.setClock(expiresAt);
    const badContexts = [
      null, worker, { ...applicant, source: 'http' },
      { ...applicant, appId: 'wrong-app' }, { ...applicant, environmentId: 'wrong-env' },
    ];
    for (const context of badContexts) {
      const offset = f.calls.length;
      const result = await s.send('fee', confirmation, context);
      assert.equal(result.error.code, 'ACCESS_DENIED');
      assert.equal(f.calls.length, offset);
    }
    const outsider = { ...applicant, openId: 'visitor' };
    const denied = await s.unchanged(() => s.send('fee', confirmation, outsider));
    assert.equal(denied.result.status, 'rejected');
    assert.deepEqual(denied.writes, []);

    for (const context of [applicant, worker, { ...singleWorker, environmentId: 'wrong-env' },
      { ...singleWorker, tradeId: 'wrong-trade' }, { ...singleWorker, requestId: '' }]) {
      const offset = f.calls.length;
      assert.deepEqual(await other.scanRepairSupplement(data.tradeId, context), { status: 'rejected' });
      assert.equal(f.calls.length, offset);
    }
    for (const context of [applicant, { ...worker, scope: 'job.formCommission' },
      { ...worker, environmentId: 'wrong-env' }, { ...worker, objectId: data.tradeId },
      { ...worker, requestId: '' }, { ...worker, roundId: '' }]) {
      const offset = f.calls.length;
      assert.deepEqual(await other.scanDue('scan', {}, context), { status: 'rejected' });
      assert.equal(f.calls.length, offset);
    }
    assert.equal((await s.send('fee', confirmation, applicant)).status, 'succeeded');
    await host.seal(data.tradeId, expiresAt);
    f.setClock(expiresAt + 1);
    await s.scan(data.tradeId, other);
    assert.equal(main(data).commissionFen, 101);
    const offset = f.calls.length;
    assert.deepEqual(await other.scanDue('scan', {}, null), { status: 'rejected' });
    assert.deepEqual(await other.scanRepairSupplement(data.tradeId, null), { status: 'rejected' });
    assert.equal((await s.send('fee', confirmation, worker)).error.code, 'ACCESS_DENIED');
    assert.equal(f.calls.length, offset);
    assert.equal(f.all(s.mapping.commissions).length, 1);
    return;
  }

  if (mode === 'pagination counts') {
    const items = [];
    for (const label of ['a', 'b', 'c', 'd']) items.push(await s.first('fr98-' + label));
    await cover(items, until);
    f.setClock(until + 1);
    const offset = f.calls.length;
    const head = await scan(1, 'fr98-head', { batchSize: 2 });
    const firstCalls = f.calls.length - offset;
    assert.deepEqual([head.processed, head.deferred, typeof head.nextCursor], [2, 0, 'string']);
    const checkpoint = host.current();
    const ordered = items.map(item => item.tradeId).sort();
    assert.deepEqual([checkpoint.after.dueAt, checkpoint.after.tradeId], [until, ordered[1]]);
    const late = await s.first('fr98-late', { effectiveAt: start - 1 });
    await cover([late], until);
    f.setClock(until + 2);
    const tailOffset = f.calls.length;
    const tail = await scan(1, 'fr98-tail', { cursor: head.nextCursor, batchSize: 2 }, s.bindSupplement());
    const tailCalls = f.calls.length - tailOffset;
    assert.deepEqual(tail, { processed: 2, deferred: 0 });
    assert.deepEqual([host.current().view, host.current().watermark, host.current().at],
      [checkpoint.view, checkpoint.watermark, checkpoint.at]);
    assert.equal(main(late), undefined);
    assert.deepEqual(f.all(s.mapping.commissions).map(row => row.tradeId).sort(), ordered);
    const nextOffset = f.calls.length;
    assert.deepEqual(await scan(2, 'fr98-new', { batchSize: 2 }, s.bindSupplement()), { processed: 1, deferred: 0 });
    assert.equal(f.read(views, host.current().view).previousWatermark, checkpoint.watermark);
    assert.equal(f.all(s.mapping.commissions).length, 5);
    assert.equal(main(late).commissionFen, 51);
    assert.deepEqual([firstCalls, tailCalls, f.calls.length - nextOffset], [115, 97, 77]);
    return;
  }

  if (mode === 'lookup counts') {
    for (const decision of [true, false]) {
      const module = decision ? 'fee' : 'trade';
      const data = await s.revised('fr98-' + module);
      const request = decision ? data.decide('accept', data.next.feeVersionId) : data.object('dispute', data.base);
      f.setClock(decision ? expiresAt : until);
      f.onCommit(session => {
        if (![...session.writes.keys()].some(key => key.startsWith(ctx.collections.idempotency + '/'))) return;
        f.onCommit(undefined);
        return true;
      });
      const offset = f.calls.length;
      assert.equal((await s.send(module, request, applicant)).status, 'unknown');
      const submitCalls = f.calls.length - offset;
      const target = s.bindSupplement();
      const queryOffset = f.calls.length;
      const query = await s.unchanged(() => s.lookup(module, request, applicant, target));
      const queryCalls = f.calls.length - queryOffset;
      assert.deepEqual(query.writes, []);
      assert.equal(query.result.status, 'succeeded');
      assert.equal(query.result.value.original.requestId, request.requestId);
      const wrong = await s.unchanged(() => s.lookup(module, request, ctx.invocation, target));
      assert.notEqual(wrong.result.status, 'succeeded');
      assert.deepEqual(wrong.writes, []);
      const changed = structuredClone(request);
      if (decision) changed.payload.decision = '拒绝';
      else changed.payload.body = '变更异议';
      const mismatch = await s.unchanged(() => s.send(module, changed, applicant, target));
      assert.equal(mismatch.result.status, 'rejected');
      assert.deepEqual(mismatch.writes, []);
      assert.deepEqual([submitCalls, queryCalls], decision ? [105, 7] : [53, 6]);
    }
    return;
  }

  if (mode === 'pagination') {
    const early = await s.revised('candidate-early', { submittedAt: start + 20 * hour });
    const due = start + 44 * hour;
    const a = await s.first('candidate-same-a');
    const b = await s.first('candidate-same-b', { amount: '0.00' });
    const c = await s.revised('candidate-equal', { submittedAt: start + 48 * hour });
    const late = await s.revised('candidate-late');
    const bad = await s.first('candidate-bad');
    const cancelled = await s.first('candidate-cancelled');
    const nonRepair = await s.first('candidate-nonrepair');
    const unknown = await s.open('candidate-unknown');
    await unknown.end();
    f.seed(trades, cancelled.tradeId, { ...cancelled.readTrade(), state: 'cancelled' });
    f.seed(demands, nonRepair.readTrade().objectId, { ...f.read(demands, nonRepair.readTrade().objectId), kind: 'errand' });
    f.seed(settlements, bad.tradeId, { ...bad.balance(), supplementUntil: until - 1 });
    await cover([early], due - 1);
    f.setClock(due);
    assert.deepEqual(await scan(1, 'exact24'), { processed: 0, deferred: 0 });
    f.setClock(due + 1);
    await cover([early], due);
    f.onCommit(session => {
      if (session.writes.get(fees + '/' + early.next.feeVersionId)?.state !== 'expired') return;
      f.onCommit(undefined);
      return true;
    });
    assert.deepEqual(await scan(2, 'close24'), { processed: 1, deferred: 0 });
    assert.equal(host.current().dispatched, 1);
    assert.equal(f.read(fees, early.next.feeVersionId).state, 'expired');
    assert.equal(early.readTrade().pendingFeeId, null);
    assert.equal(main(early), undefined);
    f.setClock(until);
    assert.deepEqual(await scan(3, 'exact72'), { processed: 0, deferred: 0 });
    f.setClock(until + 1);
    await cover([early, a, b, c], until);
    const head = await scan(4, 'head', { batchSize: 2 });
    assert.deepEqual([head.processed, head.deferred, typeof head.nextCursor], [2, 0, 'string']);
    assert.deepEqual(await scan(4, 'head', { batchSize: 2 }), head);
    assert.equal((await scan(4, 'fake', { cursor: 'bogus' })).error, 'SCAN_INCOMPLETE');
    assert.equal((await other.scanDue('scan', { cursor: head.nextCursor }, { ...job(4, 'wrong-round'), roundId: 'other' })).error, 'SCAN_INCOMPLETE');
    const behind = await s.first('candidate-behind', { effectiveAt: start - 1 });
    f.seed(settlements, bad.tradeId, { ...bad.balance(), supplementUntil: until });
    f.setClock(until + 2);
    await cover([behind, bad], until);
    assert.deepEqual(await scan(4, 'tail', { cursor: head.nextCursor }, s.bindSupplement()), { processed: 2, deferred: 0 });
    assert.equal(main(behind), undefined);
    assert.equal(main(late), undefined);
    assert.equal(main(b).commissionFen, 0);
    assert.equal(host.current().at, until + 1);
    assert.deepEqual(await scan(5, 'new-view'), { processed: 2, deferred: 0 });
    assert.ok(main(behind).formedAt === main(bad).formedAt);
    assert.equal(f.read(anomalies, bad.tradeId).reason, 'REPAIR_SCAN_ELIGIBILITY_UNCONFIRMED');
    f.setClock(expiresAt + 1);
    await cover([late], expiresAt);
    assert.deepEqual(await scan(6, 'late'), { processed: 1, deferred: 0 });
    assert.deepEqual([main(late).commissionFen, main(late).month], [51, '2027-01']);
    return;
  }

  if (mode === 'resume') {
    const lost = await s.first('candidate-committed', { effectiveAt: start - 3 });
    const failed = await s.first('candidate-failed', { effectiveAt: start - 2 });
    const healthy = await s.first('candidate-healthy', { effectiveAt: start - 1 });
    f.setClock(until + 1);
    await cover([lost, failed, healthy], until);
    let interrupted = false;
    f.onCommit(session => {
      const checkpoint = session.writes.get(checkpoints + '/scan');
      if (checkpoint && JSON.parse(checkpoint.checkpoint).page?.entries[0].status === 'succeeded') {
        f.onCommit(undefined);
        interrupted = true;
        throw new Error('synthetic worker failed before recording result');
      }
    });
    assert.equal((await scan(1, 'interrupted')).error, 'SCAN_INCOMPLETE');
    assert.ok(interrupted);
    assert.equal(main(lost).commissionFen, 51);
    assert.equal(host.current().page.entries[0].status, 'started');
    f.failInsert((name, row) => name === s.mapping.commissions && row._id === failed.tradeId);
    const offset = f.calls.length;
    assert.deepEqual(await scan(1, 'resume', {}, s.bindSupplement()), { processed: 2, deferred: 1, error: 'SCAN_INCOMPLETE' });
    const calls = f.calls.slice(offset).filter(call => call.name === s.mapping.commissions && call.id === lost.tradeId);
    assert.deepEqual(calls.map(call => call.action), ['database.getDocument']);
    assert.equal(main(failed), undefined);
    assert.equal(main(healthy).commissionFen, 51);
    assert.equal(host.current().dispatched, 3);
    f.failInsert(undefined);
    f.setClock(until + 60_000);
    assert.deepEqual(await scan(2, 'before-review'), { processed: 0, deferred: 0 });
    assert.equal(f.read(parked, failed.tradeId).attempts, 0);
    f.setClock(until + 60_000 + 1);
    assert.deepEqual(await scan(3, 'review1'), { processed: 0, deferred: 0 });
    assert.equal(f.read(parked, failed.tradeId).attempts, 1);
    assert.equal(host.current().reviews, 1);
    f.setClock(until + 5 * 60_000 + 1);
    assert.deepEqual(await scan(4, 'review2'), { processed: 0, deferred: 0 });
    assert.equal(f.read(parked, failed.tradeId).attempts, 2);
    f.setClock(until + 15 * 60_000 + 1);
    assert.deepEqual(await scan(5, 'review3'), { processed: 0, deferred: 0 });
    assert.equal(f.read(parked, failed.tradeId).attempts, 3);
    assert.equal(f.read(parked, failed.tradeId).retryAt, null);
    const fresh = await s.first('candidate-new-after-unknown');
    f.setClock(until + hour);
    await cover([fresh], until);
    assert.deepEqual(await scan(6, 'fresh-candidate'), { processed: 1, deferred: 0 });
    assert.equal(host.current().dispatched, 1);
    assert.equal(main(fresh).commissionFen, 51);
    assert.deepEqual(await scan(7, 'manual-review'), { processed: 0, deferred: 0 });
    assert.equal(host.current().dispatched, 0);
    assert.equal(f.read(parked, failed.tradeId).attempts, 3);
    assert.equal(main(failed), undefined);
    return;
  }

  if (mode === 'budget') {
    for (const batchSize of [0, 51, '20', null]) assert.equal((await scan(1, 'size', { batchSize })).status, 'rejected');
    assert.equal((await other.scanDue('scan', {}, { ...job(1, 'wrong'), scope: 'job.formCommission' })).status, 'rejected');
    assert.equal((await other.scanDue('other', {}, job(1, 'target'))).status, 'rejected');
    assert.equal((await other.scanDue('scan', {}, { ...job(1, 'env'), environmentId: 'other' })).status, 'rejected');
    assert.deepEqual(await other.cloud({ module: 'job', request: { operation: 'scanDue' } }, job(1, 'public')), { transportError: 'ACCESS_DENIED' });
    for (let i = 0; i < 61; i++) await s.first(`candidate-budget-${i}`);
    f.setClock(until + 1);
    const p1 = await scan(1, 'budget-first', { batchSize: 50 });
    const p2 = await scan(1, 'budget-next', { cursor: p1.nextCursor, batchSize: 8 });
    assert.deepEqual([p1.deferred, p2.deferred], [50, 8]);
    let inserts = 0;
    f.failInsert(name => name === parked && ++inserts === 2);
    assert.deepEqual(await scan(1, 'interrupted', { cursor: p2.nextCursor }), {
      processed: 0, deferred: 0, nextCursor: p2.nextCursor, error: 'SCAN_INCOMPLETE',
    });
    assert.deepEqual(host.current().page.entries.map(entry => entry.status), ['deferred', 'started']);
    assert.equal(host.current().dispatched, 60);
    assert.equal((await scan(1, 'budget-stop', { cursor: p2.nextCursor })).error, 'SCAN_INCOMPLETE');
    f.failInsert(undefined);
    const resumed = await scan(2, 'budget-resume', { cursor: p2.nextCursor });
    assert.equal(resumed.deferred, 2);
    assert.equal(resumed.error, 'SCAN_INCOMPLETE');
    assert.equal(host.current().dispatched, 0);
    assert.deepEqual(await scan(2, 'last', { cursor: resumed.nextCursor }), { processed: 0, deferred: 1 });
    assert.equal((await scan(1, 'old-round')).error, 'SCAN_INCOMPLETE');
    assert.deepEqual(host.sizes, [50, 8, 2, 20]);
    assert.equal(f.all(parked).length, 61);
    return;
  }

  if (mode === 'park failure') {
    const items = [];
    for (let i = 0; i < 5; i++) items.push(await s.first('candidate-park-' + i));
    f.setClock(until + 1);
    assert.equal((await s.scan(items[0].tradeId, other)).status, 'deferred');
    assert.equal(main(items[0]), undefined);
    const first = await scan(1, 'first', { batchSize: 1 });
    f.failInsert(parked);
    const interrupted = await scan(1, 'fail', { cursor: first.nextCursor, batchSize: 1 });
    assert.equal(interrupted.error, 'SCAN_INCOMPLETE');
    assert.equal(interrupted.nextCursor, first.nextCursor);
    assert.equal(host.current().pages, 1);
    assert.equal(f.all(parked).length, 1);
    f.failInsert(undefined);
    const second = await scan(1, 'second', { cursor: first.nextCursor });
    assert.equal(second.error, 'SCAN_INCOMPLETE');
    assert.equal(second.deferred, 1);
    const third = await scan(1, 'third', { cursor: second.nextCursor, batchSize: 1 });
    assert.equal(third.deferred, 1);
    assert.equal(host.current().pages, 3);
    assert.equal(host.current().dispatched, 3);
    const stopped = await scan(1, 'fourth', { cursor: third.nextCursor });
    assert.equal(stopped.error, 'SCAN_INCOMPLETE');
    assert.equal(stopped.nextCursor, third.nextCursor);
    assert.deepEqual(await scan(2, 'next', { cursor: third.nextCursor }), { processed: 0, deferred: 2 });
    assert.equal(f.all(parked).length, 5);
    assert.deepEqual(host.sizes, [1, 1, 1, 20]);
    const state = host.current();
    f.seed(checkpoints, 'scan', { checkpoint: JSON.stringify({ ...state, dispatched: -1 }) });
    assert.equal((await scan(3, 'invalid-checkpoint')).error, 'SCAN_INCOMPLETE');
    assert.equal(host.current().dispatched, -1);
    return;
  }

  if (mode === 'takeover') {
    const data = await s.first('candidate-takeover');
    f.setClock(until + 1);
    await cover([data], until);
    const entered = latch(), resume = latch();
    f.onCommit(async session => {
      if (!session.writes.has(s.mapping.commissions + '/' + data.tradeId)) return;
      f.onCommit(undefined);
      entered.release();
      await resume.waiting;
    });
    const stale = scan(1, 'old-holder');
    await entered.waiting;
    try {
      assert.equal((await scan(1, 'busy', {}, s.bindSupplement())).error, 'SCAN_INCOMPLETE');
      f.setClock(until + 30_001);
      const recovered = await scan(1, 'takeover', {}, s.bindSupplement());
      assert.deepEqual(recovered, { processed: 0, deferred: 1, error: 'SCAN_INCOMPLETE' });
      assert.equal(host.current().dispatched, 1);
      assert.equal(f.read(parked, data.tradeId).status, 'unknown');
    } finally { resume.release(); }
    assert.equal((await stale).error, 'SCAN_INCOMPLETE');
    assert.equal(main(data), undefined);
    assert.equal(host.current().last.requestId, 'takeover');
    const duplicate = await Promise.all([s.scan(data.tradeId, other), s.scan(data.tradeId, s.bindSupplement())]);
    assert.deepEqual(duplicate.map(result => result.status).sort(), ['succeeded', 'unknown']);
    assert.equal(f.all(s.mapping.commissions).length, 1);
    assert.deepEqual((await s.unchanged(() => s.scan(data.tradeId, other))).writes, []);
    f.setClock(until + 90_001);
    assert.deepEqual(await scan(2, 'reconcile'), { processed: 0, deferred: 0 });
    assert.equal(f.read(parked, data.tradeId).status, 'succeeded');
    return;
  }

  for (const [index, operation] of ['decide', 'raiseObjection'].entries()) {
    const data = await s.revised(`candidate-ingress-${operation}`);
    const decision = operation === 'decide';
    const deadline = decision ? expiresAt : until;
    const module = decision ? 'fee' : 'trade';
    const request = decision ? data.decide('accept', data.next.feeVersionId) : data.object('dispute', data.base);
    const entered = latch(), resume = latch();
    const committed = mode === 'admission recovery';
    let admissionWritten = false;
    f.setClock(deadline);
    await host.seal(data.tradeId, deadline - 1);
    f.onCommit(async session => {
      if (![...session.writes.keys()].some(key => key.startsWith(s.mapping.admissions + '/'))) return;
      if (committed && !admissionWritten) {
        admissionWritten = true;
        return;
      }
      f.onCommit(undefined);
      entered.release();
      await resume.waiting;
      return committed;
    });
    const pending = s.send(module, request, applicant);
    await entered.waiting;
    try {
      assert.equal(f.all(s.mapping.admissions).some(row => row.requestId === request.requestId), committed);
      f.setClock(expiresAt + 1);
      if (committed) await host.seal(data.tradeId, expiresAt);
      assert.equal((await s.scan(data.tradeId, other)).status, 'deferred');
      assert.deepEqual(await scan(index * 3 + 1, 'watermark-gap'), { processed: 0, deferred: 1 });
      assert.equal(main(data), undefined);
      assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
      const queried = await s.unchanged(() => s.lookup(module, request, applicant, other));
      assert.deepEqual([queried.result.status, queried.writes], ['unknown', []]);
    } finally { resume.release(); }
    assert.equal((await pending).status, committed ? 'unknown' : 'succeeded');
    const admission = f.all(s.mapping.admissions).find(row => row.requestId === request.requestId);
    assert.deepEqual([admission.receivedAt, admission.sequence, admission.original.operationKey], [deadline, 2, request.operationKey]);
    assert.equal(admission.original.payload[0], request.expectedVersion);
    if (committed) {
      const changed = structuredClone(request);
      if (decision) changed.payload.decision = '拒绝';
      else changed.payload.body = '变更异议';
      assert.equal((await s.send(module, changed, applicant, other)).status, 'rejected');
      const original = await s.unchanged(() => s.lookup(module, request, applicant, other));
      assert.equal(original.result.status, 'succeeded');
      assert.deepEqual(original.writes, []);
    }
    await s.recovery(module, request, applicant, other);
    await host.seal(data.tradeId, expiresAt, true);
    assert.equal((await s.scan(data.tradeId, other)).status, 'deferred');
    await host.seal(data.tradeId, expiresAt);
    assert.deepEqual(await scan(index * 3 + 2, 'watermark-complete'), { processed: 1, deferred: 0 });
    if (decision) {
      assert.equal(main(data).commissionFen, 101);
      assert.deepEqual((await s.unchanged(() => s.scan(data.tradeId, s.bindSupplement()))).writes, []);
      assert.equal(f.all(s.mapping.commissions).filter(row => row.tradeId === data.tradeId).length, 1);
    } else {
      assert.equal(main(data), undefined);
      assert.equal(f.read(fees, data.next.feeVersionId).state, 'expired');
      const objection = f.read(s.mapping.objections, data.tradeId);
      f.seed(s.mapping.objections, data.tradeId, { ...objection, state: '解除中' });
      assert.equal((await s.scan(data.tradeId, other)).status, 'deferred');
      f.seed(s.mapping.objections, data.tradeId, { ...objection, state: '已解除' });
      assert.deepEqual(await scan(index * 3 + 3, 'released'), { processed: 1, deferred: 0 });
      assert.equal(main(data).commissionFen, 51);
    }
  }
}

module.exports = { verifyCandidateBatch, batchPorts };
