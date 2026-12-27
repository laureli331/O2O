'use strict';

const assert = require('node:assert/strict');
const { candidateSupplementFixture, start, hour, until, expiresAt } = require('./fr00-95-supplement.cjs');

const compare = (a, b) => a.dueAt - b.dueAt || (a.tradeId < b.tradeId ? -1 : Number(a.tradeId > b.tradeId));
const isTerminal = status => status === 'succeeded' || status === 'expired';

function batchFixture(ctx) {
  const { f, trades, settlements, fees, demands, shared, readDocument, now } = ctx;
  const candidate = candidateSupplementFixture(ctx);
  const { mapping, scan } = candidate;

  // A frozen, in-memory cohort. This is the test's view of discovery, separate from the candidate's transaction.
  function begin(at, parked = []) {
    const items = [];
    for (const trade of f.all(trades)) {
      const tradeId = trade._id;
      if (f.read(demands, trade.objectId)?.kind !== 'repair' || parked.includes(tradeId)
        || f.read(mapping.commissions, tradeId)) continue;
      const settlement = f.read(settlements, tradeId);
      const eligibility = shared.supplementEligibility(trade, settlement, at);
      if (!eligibility?.until) continue;
      const pending = f.read(fees, trade.pendingFeeId);
      const dueAt = pending ? pending.expiresAt : eligibility.until;
      if (Number.isSafeInteger(dueAt) && dueAt < at) items.push({ tradeId, dueAt, pendingId: pending?._id });
    }
    return { at, items: items.sort(compare), cursor: null, journal: {} };
  }

  async function inspect(item) {
    return f.writeFixtures(async tx => {
      const main = await readDocument(tx, mapping.commissions, item.tradeId);
      const trade = await readDocument(tx, trades, item.tradeId);
      const settlement = await readDocument(tx, settlements, item.tradeId);
      const pending = item.pendingId && await readDocument(tx, fees, item.pendingId);
      if (!trade || !settlement) return { status: 'unknown' };
      if (main?.tradeId === item.tradeId && main.formedAt <= now() && trade.pendingFeeId == null) {
        const eligible = shared.supplementEligibility(trade, settlement, main.formedAt);
        const expected = eligible?.until && main.formedAt > eligible.until && shared.buildRepairMainCommission(trade, settlement, main.formedAt);
        if (expected && Object.entries(expected).every(([key, value]) => JSON.stringify(value) === JSON.stringify(main[key]))) {
          return { status: 'succeeded', value: main };
        }
      }
      if (main == null && pending?.tradeId === item.tradeId && pending.state === 'expired' && pending.expiresAt === item.dueAt
        && pending.closedAt > item.dueAt && pending.closedAt <= now() && pending.closeReason === 'supplement-revision-timeout'
        && trade.pendingFeeId !== item.pendingId) return { status: 'expired' };
      return { status: 'unknown' };
    }).catch(() => ({ status: 'unknown' }));
  }

  async function page(round, batchSize, target, afterScan = () => {}) {
    const items = round.items.filter(item => !round.cursor || compare(item, round.cursor) > 0).slice(0, batchSize);
    const statuses = [];
    let incomplete = false;
    for (const item of items) {
      const prior = round.journal[item.tradeId];
      let result = prior;
      if (prior?.status === 'unknown') result = await inspect(item);
      if (!prior) {
        // Record intent before dispatch so a lost page or worker response is distinguishable from undispatched work.
        round.journal[item.tradeId] = { status: 'unknown' };
        result = await scan(item.tradeId, target);
        await afterScan(item, result);
        if (result.status === 'unknown') result = await inspect(item);
      }
      round.journal[item.tradeId] = result;
      statuses.push([item.tradeId, result.status]);
      incomplete ||= result.status === 'unknown' || result.status === 'rejected';
    }
    if (items.length) round.cursor = items.at(-1);
    return { processed: statuses.filter(([, status]) => isTerminal(status)).length,
      deferred: statuses.filter(([, status]) => !isTerminal(status)).length,
      nextCursor: round.items.some(item => compare(item, round.cursor) > 0) ? round.cursor : undefined,
      ...(incomplete ? { error: 'SCAN_INCOMPLETE' } : {}), statuses };
  }

  return { ...candidate, begin, inspect, page };
}

async function verifyBatchScan(ctx, mode) {
  const { f, fees, trades, settlements, demands, applicant, latch } = ctx;
  const { mapping, bindSupplement, open, first, revised, send, scan, lookup, unchanged, recovery, begin, inspect, page } = batchFixture(ctx);
  const other = bindSupplement();

  if (mode === 'pagination') {
    const early = await revised('batch-early', { submittedAt: start + 20 * hour });
    const late = await revised('batch-late');
    const equal = await revised('batch-equal', { submittedAt: start + 48 * hour });
    const firstA = await first('batch-a');
    const firstB = await first('batch-b', { amount: '0.00' });
    const prior = await first('batch-already-commissioned');
    f.setClock(until + 1);
    assert.equal((await scan(prior.tradeId, other)).value.commissionFen, 51);
    const historical = await open('batch-historical');
    f.seed(settlements, historical.tradeId, { ...historical.balance(), serviceFen: 0, expenseFen: 0 });
    await historical.end();
    const unknown = await open('batch-unknown');
    await unknown.end();
    const pending = await open('batch-pending-first');
    await pending.end();
    await pending.submit(pending.propose('first', '7.00'));
    const cancelled = await first('batch-cancelled');
    f.seed(trades, cancelled.tradeId, { ...cancelled.readTrade(), state: 'cancelled' });
    const nonRepair = await first('batch-errand');
    const demandId = nonRepair.readTrade().objectId;
    f.seed(demands, demandId, { ...f.read(demands, demandId), kind: 'errand' });
    const invalid = await first('batch-invalid');
    f.seed(settlements, invalid.tradeId, { ...invalid.balance(), supplementUntil: until - 1 });

    const earlyAt = start + 44 * hour;
    assert.deepEqual(begin(earlyAt).items, []);
    f.setClock(earlyAt + 1);
    const earlyRound = begin(earlyAt + 1);
    assert.deepEqual(earlyRound.items.map(item => item.tradeId), [early.tradeId]);
    assert.deepEqual((await page(earlyRound, 2, other)).statuses, [[early.tradeId, 'expired']]);
    assert.equal(f.read(fees, early.next.feeVersionId).state, 'expired');
    assert.equal(f.read(mapping.commissions, early.tradeId), undefined);
    assert.deepEqual(begin(until).items, []);

    f.setClock(until + 1);
    const round = begin(until + 1);
    const expected = [early, equal, firstA, firstB].map(data => data.tradeId).sort();
    assert.deepEqual(round.items.map(item => item.tradeId), expected);
    assert.ok(round.items.every(item => item.dueAt === until));
    const head = await page(round, 2, other);
    assert.deepEqual(head.statuses, expected.slice(0, 2).map(id => [id, 'succeeded']));
    assert.equal(head.nextCursor.tradeId, expected[1]);

    const inserted = await first('batch-inserted-behind', { effectiveAt: start - 1 });
    const insertedAhead = await first('batch-inserted-ahead', { effectiveAt: start + 1 });
    f.seed(settlements, invalid.tradeId, { ...invalid.balance(), supplementUntil: until });
    f.setClock(until + 2);
    const tail = await page(round, 2, other);
    assert.deepEqual(tail.statuses, expected.slice(2).map(id => [id, 'succeeded']));
    assert.equal(tail.nextCursor, undefined);
    for (const id of expected.slice(2)) assert.equal(f.read(mapping.commissions, id).formedAt, until + 2);
    assert.equal(f.read(mapping.commissions, firstB.tradeId).commissionFen, 0);
    const next = begin(until + 2);
    assert.deepEqual(next.items.map(item => item.tradeId), [inserted.tradeId, invalid.tradeId, insertedAhead.tradeId]);
    assert.ok(compare(next.items[0], head.nextCursor) < 0);
    assert.ok(compare(next.items[2], head.nextCursor) > 0);
    await page(next, 3, other);
    assert.deepEqual(begin(expiresAt).items, []);

    f.setClock(expiresAt + 1);
    const final = begin(expiresAt + 1);
    assert.deepEqual(final.items.map(item => item.tradeId), [late.tradeId]);
    assert.equal((await page(final, 2, other)).processed, 1);
    const main = f.read(mapping.commissions, late.tradeId);
    assert.deepEqual([main.basisFen, main.commissionFen, main.month], [1010, 51, '2027-01']);
    assert.deepEqual((await unchanged(() => scan(late.tradeId, other))).writes, []);
    assert.deepEqual(begin(expiresAt + 1).items, []);
    return;
  }

  if (mode === 'resume') {
    const lead = await first('batch-lead', { effectiveAt: start - 4 });
    const failed = await first('batch-fail', { effectiveAt: start - 3 });
    const lost = await first('batch-lost', { effectiveAt: start - 2 });
    const lostExpiry = await revised('batch-lost-expiry', { submittedAt: start + 20 * hour });
    const healthy = await first('batch-healthy', { effectiveAt: start - 1 });
    const remainder = await first('batch-remainder');
    f.setClock(start + 44 * hour + 1);
    const expiryRound = begin(start + 44 * hour + 1);
    f.onCommit(() => { f.onCommit(undefined); return true; });
    assert.deepEqual((await page(expiryRound, 1, other)).statuses, [[lostExpiry.tradeId, 'expired']]);
    assert.equal(f.read(mapping.commissions, lostExpiry.tradeId), undefined);

    f.setClock(until + 1);
    const round = begin(until + 1);
    const { nextCursor } = await page(round, 1, other);
    assert.equal(nextCursor.tradeId, lead.tradeId);
    const before = failed.readTrade();
    f.failInsert(mapping.commissions);
    await assert.rejects(page(round, 4, other, async (item, result) => {
      if (item.tradeId === failed.tradeId) {
        assert.equal(result.status, 'unknown');
        assert.deepEqual(failed.readTrade(), before);
        f.failInsert(undefined);
        f.onCommit(session => {
          if (!session.writes.has(mapping.commissions + '/' + lost.tradeId)) return;
          f.onCommit(undefined);
          return true;
        });
      }
      if (item.tradeId === lost.tradeId) {
        assert.equal(result.status, 'unknown');
        assert.equal(f.read(mapping.commissions, lost.tradeId).commissionFen, 51);
        throw new Error('synthetic worker interruption');
      }
    }), /synthetic worker interruption/);
    assert.deepEqual(round.cursor, nextCursor);
    assert.equal(f.read(mapping.commissions, healthy.tradeId), undefined);

    // A new worker starts from the last saved cursor and per-item journal, on an independent binding.
    const resumed = structuredClone(round);
    const offset = f.calls.length;
    let readFailed = false;
    f.setReadOverride((name, id, row) => {
      if (name === mapping.commissions && id === failed.tradeId) {
        readFailed = true;
        throw new Error('synthetic read-only lookup failure');
      }
      return row;
    });
    let firstPage;
    try { firstPage = await page(resumed, 4, bindSupplement()); }
    finally { f.setReadOverride(undefined); }
    assert.equal(readFailed, true);
    assert.equal(firstPage.error, 'SCAN_INCOMPLETE');
    assert.deepEqual([firstPage.processed, firstPage.deferred], [3, 1]);
    assert.equal(firstPage.statuses[0][1], 'unknown');
    assert.deepEqual(firstPage.statuses[1], [lost.tradeId, 'succeeded']);
    const resumedCalls = f.calls.slice(offset);
    const firstRead = resumedCalls.findIndex(call => call.action === 'database.getDocument' && call.name === mapping.commissions && call.id === lost.tradeId);
    const firstWrite = resumedCalls.findIndex(call => /insertDocument|modifyDocument/.test(call.action));
    assert.ok(firstRead >= 0 && firstRead < firstWrite);
    assert.ok(!resumedCalls.some(call => /insertDocument|modifyDocument/.test(call.action) && call.id === lost.tradeId));
    const tail = await page(resumed, 4, other);
    assert.equal(tail.processed, 1);
    assert.equal(tail.nextCursor, undefined);
    assert.equal(f.read(mapping.commissions, remainder.tradeId)?.commissionFen, 51);

    const failedItem = resumed.items.find(item => item.tradeId === failed.tradeId);
    const unresolved = await unchanged(() => inspect(failedItem));
    assert.equal(unresolved.result.status, 'unknown');
    assert.deepEqual(unresolved.writes, []);
    assert.deepEqual(begin(until + 1, [failed.tradeId]).items, []);
    // The injected write failure established rollback in this test. Absence of a record alone would not permit retry.
    const approvedRetry = begin(until + 1);
    assert.deepEqual(approvedRetry.items.map(item => item.tradeId), [failed.tradeId]);
    assert.equal((await page(approvedRetry, 1, other)).processed, 1);
    assert.deepEqual((await unchanged(() => scan(failed.tradeId, other))).writes, []);
    return;
  }

  const raceFixture = { mapping, bindSupplement, first, revised, send, scan, lookup, unchanged, recovery, begin, page };
  if (mode === 'pre-commit boundary') await verifyUncommittedAdmission(ctx, raceFixture);
  else await verifyAdmissionRaces(ctx, raceFixture);
}

async function verifyUncommittedAdmission(ctx, fixture) {
  const { f, applicant, latch } = ctx;
  const { mapping, bindSupplement, revised, send, lookup, unchanged, begin, page } = fixture;
  const other = bindSupplement();

  for (const operation of ['decide', 'raiseObjection']) {
    const scenario = await revised('batch-pre-commit-' + operation);
    const decision = operation === 'decide';
    const module = decision ? 'fee' : 'trade';
    const request = decision ? scenario.decide('accept', scenario.next.feeVersionId) : scenario.object('object', scenario.base);
    const arriving = latch(), resume = latch();
    f.setClock(decision ? expiresAt : until);
    f.onCommit(async session => {
      if (![...session.writes.keys()].some(key => key.startsWith(mapping.admissions + '/'))) return;
      f.onCommit(undefined);
      arriving.release();
      await resume.waiting;
    });
    const submitting = send(module, request, applicant);
    await arriving.waiting;
    try {
      assert.equal(f.all(mapping.admissions).some(row => row.requestId === request.requestId), false);
      f.setClock(expiresAt + 1);
      const result = await page(begin(expiresAt + 1), 1, other);
      assert.deepEqual(result.statuses, [[scenario.tradeId, 'succeeded']]);
      assert.equal(f.read(mapping.commissions, scenario.tradeId).commissionFen, 51);
    } finally {
      resume.release();
    }
    assert.equal((await submitting).status, 'unknown');
    const lookedUp = await unchanged(() => lookup(module, request, applicant, other));
    assert.deepEqual([lookedUp.result.status, lookedUp.writes], ['unknown', []]);
  }
}

async function verifyAdmissionRaces(ctx, fixture) {
  const { f, fees, applicant, latch } = ctx;
  const { mapping, bindSupplement, first, revised, send, scan, lookup, unchanged, recovery, begin, page } = fixture;
  const other = bindSupplement();

  for (const operation of ['decide', 'raiseObjection']) {
    const scenario = await revised('batch-admit-' + operation);
    const decision = operation === 'decide';
    const module = decision ? 'fee' : 'trade';
    const request = decision ? scenario.decide('accept', scenario.next.feeVersionId) : scenario.object('object', scenario.base);
    const admissionField = decision ? 'supplementDecisionAdmissionId' : 'supplementObjectionAdmissionId';
    const processing = latch(), resume = latch();
    let admissionCommitted = false;
    f.setClock(decision ? expiresAt : until);
    f.onCommit(async session => {
      if (![...session.writes.keys()].some(key => key.startsWith(mapping.admissions + '/'))) return;
      if (!admissionCommitted) { admissionCommitted = true; return; }
      f.onCommit(undefined);
      processing.release();
      await resume.waiting;
      return true;
    });
    const requestResult = send(module, request, applicant);
    await processing.waiting;
    try {
      const admissionId = scenario.readTrade()[admissionField];
      const admission = f.read(mapping.admissions, admissionId);
      assert.equal(admission.state, 'received');
      assert.equal(admission.receivedAt, decision ? expiresAt : until);
      f.setClock(expiresAt + 1);
      const round = begin(expiresAt + 1);
      const blocked = await unchanged(() => page(round, 4, other));
      assert.ok(blocked.result.statuses.some(([id, status]) => id === scenario.tradeId && status === 'deferred'));
      assert.deepEqual(blocked.writes, []);
      assert.equal(f.read(fees, scenario.next.feeVersionId).state, 'pending');
      const pending = await unchanged(() => lookup(module, request, applicant, other));
      assert.deepEqual([pending.result.status, pending.writes], ['unknown', []]);
    } finally {
      resume.release();
    }
    assert.equal((await requestResult).status, 'unknown');
    await recovery(module, request, applicant, other);
    assert.equal(scenario.readTrade()[admissionField], null);
    if (!decision) {
      const round = begin(expiresAt + 1);
      assert.deepEqual((await page(round, 2, other)).statuses, [[scenario.tradeId, 'expired']]);
      assert.equal(f.read(mapping.commissions, scenario.tradeId), undefined);
      const objection = f.read(mapping.objections, scenario.tradeId);
      f.seed(mapping.objections, scenario.tradeId, { ...objection, state: '解除中' });
      assert.deepEqual((await page(begin(expiresAt + 1), 2, other)).statuses, [[scenario.tradeId, 'deferred']]);
      const fresh = await first('batch-unblocked-fresh');
      f.setClock(expiresAt + 1);
      assert.deepEqual((await page(begin(expiresAt + 1, [scenario.tradeId]), 1, other)).statuses, [[fresh.tradeId, 'succeeded']]);
      f.seed(mapping.objections, scenario.tradeId, { ...objection, state: '已解除' });
      assert.equal((await page(begin(expiresAt + 1), 2, other)).processed, 1);
      continue;
    }

    const both = latch(), release = latch();
    let commits = 0;
    f.onCommit(async session => {
      if (!session.writes.has(mapping.commissions + '/' + scenario.tradeId)) return;
      if (++commits === 2) both.release();
      await release.waiting;
    });
    const left = page(begin(expiresAt + 1), 2, other);
    const right = page(begin(expiresAt + 1), 2, bindSupplement());
    await both.waiting;
    release.release();
    assert.deepEqual((await Promise.all([left, right])).map(result => result.statuses), [
      [[scenario.tradeId, 'succeeded']], [[scenario.tradeId, 'succeeded']],
    ]);
    f.onCommit(undefined);
    const main = f.all(mapping.commissions).filter(row => row.tradeId === scenario.tradeId);
    assert.equal(main.length, 1);
    assert.equal(main[0].commissionFen, 101);
    assert.deepEqual((await unchanged(() => scan(scenario.tradeId, other))).writes, []);
  }
}

module.exports = { verifyBatchScan };
