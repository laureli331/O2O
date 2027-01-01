'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
const { slots } = require('../tools/fr00-116-repair-limits.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { entry, evidence, head, window } = require('./helpers/fr00-128-worker.cjs');

const command = {
  subject: entry.original.subject, feeObject: 'synthetic-fee', operation: entry.original.operation,
  key: entry.original.key, requestId: entry.id, digest: 'original-content',
};
const commission = {
  subject: 'scheduler', feeObject: command.feeObject, operation: 'job.formCommission',
  key: 'commission', requestId: 'B3', digest: 'commission-content',
};
const scans = ['B1', 'B2'].map(requestId => ({ ...commission, requestId, key: requestId }));
const applicant = { host: 'host-1', subject: command.subject, role: 'A' };
const secondApplicant = { ...applicant, host: 'host-2' };
const scheduler = { host: applicant.host, subject: commission.subject, role: 'B' };
const executor = { principal: 'synthetic-executor', generation: 1 };
const reader = { subject: command.subject, role: 'R', approved: true };
const operations = new Map([[command.operation, 'A'], [commission.operation, 'B']]);
const manifest = new Map([command, ...scans, commission].map(request => [request.key, request]));

function sameBinding(left, right) {
  const fields = ['subject', 'feeObject', 'operation', 'key', 'requestId'];
  return fields.every(field => left[field] === right[field]);
}

// The FR00-128 fixture supplies real same-host file coordination. This additional
// model uses its ordered journal, a controllable transport and a fake PG transaction.
// Identity, fencing and terminal proofs here are inputs for counterexamples.
function fixture() {
  const independent = controlledAnchor();
  assert.equal(independent.advance(null, 'synthetic-admission'), true);
  independent.publish(head, evidence);
  let authority = independent;
  let current = true;
  let isolated = true;
  const queue = new Map();
  let issuedToExecutor = new WeakSet();
  const business = new Map();
  const commits = { fee: null, commission: null, receipts: [], notices: [] };
  const counts = { firstSends: 0, pgTakes: 0 };
  const verifyCapacity = capacityGuard(entry.tradeId);

  function append(decide) {
    if (!authority || !current || !isolated) throw new Error('authority unavailable or stale');
    return authority.acceptSend(record => {
      const events = record.receipts ?? [];
      return { ...decide(record, events), sequence: events.length + 1 };
    });
  }

  const select = type => (independent.read(window).receipts ?? []).filter(event => event.type === type);
  const pending = events => events.find(event => event.type === 'permit' &&
    !events.some(other => other.type === 'settled' && other.attempt === event.sequence));

  function requireOpen(events, subject) {
    if (events.some(event => event.type === 'stop' ||
        (event.type === 'revoke' && event.subject === subject))) throw new Error('control already effective');
  }

  function requireCapacity(record, events, now) {
    const latest = events.findLast(event => event.type === 'costs')?.evidence ?? record.evidence;
    verifyCapacity(latest, now, record.head.window);
  }

  function admit(identity, request, now = 1) {
    const booked = manifest.get(request.key);
    if (!['host-1', 'host-2'].includes(identity.host) || identity.subject !== request.subject ||
        operations.get(request.operation) !== identity.role || !booked || !sameBinding(booked, request)) {
      throw new Error('unauthorized command');
    }
    const repeat = new Error('previous admission');
    try {
      return append((record, events) => {
        const admission = events.find(event => event.type === 'admission' && event.request.key === request.key);
        if (admission) {
          if (!sameBinding(admission.request, request) || admission.request.digest !== request.digest) {
            throw new Error('original key conflict');
          }
          repeat.admission = admission;
          throw repeat;
        }
        requireOpen(events, request.subject);
        requireCapacity(record, events, now);
        const first = events.find(event => event.type === 'admission');
        if (first && first.host !== identity.host) throw new Error('batch already reserved');
        if (pending(events)) throw new Error('terminal outcome pending');
        return { type: 'admission', request, host: identity.host, sdk: first ? 0 : slots.A };
      });
    } catch (error) {
      if (error === repeat) return repeat.admission;
      throw error;
    }
  }

  function issue(identity, admission, { now = 1, loseAck = false } = {}) {
    if (identity.host !== admission.host || identity.subject !== admission.request.subject ||
        identity.role !== operations.get(admission.request.operation)) throw new Error('unauthorized issuer');
    const permit = append((record, events) => {
      requireOpen(events, admission.request.subject);
      requireCapacity(record, events, now);
      assert.deepEqual(events.find(event => event.sequence === admission.sequence), admission);
      if (events.some(event => event.type === 'permit' && event.admission === admission.sequence)) {
        throw new Error('permit already consumed');
      }
      if (pending(events)) throw new Error('terminal outcome pending');
      // B1 and B2 only probe the pending window in this fixture. Once it
      // closes, their original admissions cannot authorize a later scan.
      if (admission.request.operation === commission.operation) {
        if (!sameBinding(admission.request, commission)) throw new Error('overlap probe outside pending window');
        const confirmed = events.some(event => event.type === 'settled' &&
          sameBinding(event.receipt, command) && event.receipt.outcome === 'committed');
        if (!confirmed) throw new Error('B3 requires a confirmed A commit');
      }
      return { type: 'permit', admission: admission.sequence, request: admission.request, ...executor };
    });
    if (loseAck) throw new Error('permit acknowledgement lost');
    issuedToExecutor.add(permit);
    return permit;
  }

  function stop() {
    return append(() => ({ type: 'stop' }));
  }

  function revoke(subject) {
    return append(() => ({ type: 'revoke', subject }));
  }

  function send(permit, { caller = executor, observeBeforeHandoff = () => [], now = 1 } = {}) {
    if (caller.principal !== permit.principal || caller.generation !== permit.generation) {
      throw new Error('unauthorized executor generation');
    }
    if (!issuedToExecutor.has(permit)) throw new Error('no live permit handoff');
    append((record, events) => {
      requireOpen(events, permit.request.subject);
      requireCapacity(record, events, now);
      assert.deepEqual(events.find(event => event.sequence === permit.sequence), permit);
      if (pending(events)?.sequence !== permit.sequence ||
          events.some(event => event.type === 'send-intent' && event.attempt === permit.sequence)) {
        throw new Error('permit already consumed');
      }
      return { type: 'send-intent', attempt: permit.sequence };
    });
    issuedToExecutor.delete(permit);
    // A send intent is local evidence and the transfer is a separate action.
    // This hook models the executor observing stop between the two actions.
    requireOpen(observeBeforeHandoff(), permit.request.subject);
    counts.firstSends++;
    queue.set(permit.sequence, permit);
  }

  function deliver(permit, { rollback = false, loseResponse = false, now = 1 } = {}) {
    if (queue.get(permit.sequence) !== permit) throw new Error('original attempt already delivered or absent');
    queue.delete(permit.sequence);
    if (now < window.from || now >= window.through) throw new Error('PG execution window expired');
    counts.pgTakes++;
    const receipt = { ...permit.request, attempt: permit.sequence, outcome: rollback ? 'rolled-back' : 'committed' };
    if (!rollback) {
      commits.receipts.push(receipt);
      if (permit.request.operation === command.operation) {
        commits.fee = permit.request.key;
        commits.notices.push(permit.request.subject, 'synthetic-owner');
      } else if (sameBinding(permit.request, commission)) {
        commits.commission = permit.request.key;
      }
    }
    business.set(permit.sequence, { receipt, loseResponse });
    if (!loseResponse) return receipt;
  }

  function settle(receipt) {
    assert.deepEqual(business.get(receipt.attempt)?.receipt, receipt, 'terminal evidence must come from PG substitute');
    return append((_, events) => {
      if (pending(events)?.sequence !== receipt.attempt) throw new Error('permit already settled or absent');
      return { type: 'settled', attempt: receipt.attempt, receipt };
    });
  }

  function sealStopped() {
    return append((_, events) => {
      const stopped = events.find(event => event.type === 'stop');
      if (!stopped || pending(events)) throw new Error('in-flight not reconciled');
      return { type: 'stop-cleared', stop: stopped.sequence };
    });
  }

  function readResult(identity, request, attempt) {
    const terminal = select('settled').find(event => event.attempt === attempt);
    const actual = business.get(attempt);
    if (!authority || !current || !isolated || identity.role !== 'R' || identity.approved !== true ||
        identity.subject !== request.subject || !terminal || !actual.loseResponse ||
        !sameBinding(terminal.receipt, request)) throw new Error('result read unavailable');
    return terminal.receipt;
  }

  return { independent, counts, commits, select, admit, issue, stop, revoke, send, deliver, settle, sealStopped, readResult,
    publishCosts: evidence => append(() => ({ type: 'costs', evidence })),
    inspectTerminal: permit => business.get(permit.sequence)?.receipt,
    bind({ reader = independent, fresh, isolatedExecutor }) {
      authority = reader;
      current = fresh;
      isolated = isolatedExecutor;
      issuedToExecutor = new WeakSet();
    },
  };
}

test('FR00-134 B-1 blocks both scheduled scans while A lacks terminal proof, then permits the original B3 once', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  const [b1, b2] = scans.map(scan => f.admit(scheduler, scan));
  const permit = f.issue(applicant, accepted);

  // Pre-admit both scans to exercise the permit check itself. These points in
  // the model do not recreate the two intermediate states of the business path.
  function assertBlocked(scan, expectedCount) {
    const before = f.independent.read(window);
    const commits = structuredClone(f.commits);
    assert.throws(() => f.issue(scheduler, scan), /terminal outcome pending/);
    assert.deepEqual(f.independent.read(window), before);
    assert.deepEqual(f.select('permit'), [permit]);
    assert.deepEqual(f.counts, { firstSends: expectedCount, pgTakes: expectedCount });
    assert.deepEqual(f.commits, commits);
    assert.equal(f.commits.commission, null);
  }

  assertBlocked(b1, 0);
  f.send(permit);
  const receipt = f.deliver(permit);
  assert.equal(receipt.outcome, 'committed');
  assert.deepEqual(f.select('settled'), []);
  assertBlocked(b2, 1);

  f.settle(receipt);
  for (const scan of [b1, b2]) {
    assert.throws(() => f.issue(scheduler, scan), /overlap probe outside pending window/);
    assert.throws(() => f.issue(scheduler, { ...scan, request: commission }), { code: 'ERR_ASSERTION' });
  }
  assert.deepEqual(f.select('permit'), [permit]);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.equal(f.commits.commission, null);
  const original = f.admit(scheduler, commission);
  const b3 = f.issue(scheduler, original);
  f.send(b3);
  const result = f.deliver(b3);
  assert.ok(sameBinding(result, commission));
  f.settle(result);
  assert.deepEqual(f.admit(scheduler, commission), original);
  assert.throws(() => f.issue(scheduler, original), /permit already consumed/);
  assert.deepEqual(f.select('permit').map(event => event.request.requestId), ['A', 'B3']);
  assert.deepEqual(f.counts, { firstSends: 2, pgTakes: 2 });
  assert.equal(f.commits.commission, commission.key);
});

test('FR00-134 B-1 a verified rollback of A still denies B3', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  f.send(permit);
  const receipt = f.deliver(permit, { rollback: true });
  assert.equal(receipt.outcome, 'rolled-back');
  f.settle(receipt);
  assert.deepEqual(f.select('settled').map(event => event.receipt), [receipt]);
  const b3 = f.admit(scheduler, commission);
  assert.throws(() => f.issue(scheduler, b3), /B3 requires a confirmed A commit/);
  assert.deepEqual(f.select('permit'), [permit]);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.deepEqual(f.commits, { fee: null, commission: null, receipts: [], notices: [] });
});

test('FR00-134 B-1 two host identities share one reservation and each permit waits for the prior terminal proof', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  assert.deepEqual(f.admit(secondApplicant, command), accepted);
  assert.throws(() => f.admit(secondApplicant, { ...command, digest: 'changed' }), /original key conflict/);
  assert.throws(() => f.admit({ ...scheduler, host: secondApplicant.host }, commission), /batch already reserved/);
  assert.throws(() => f.issue(secondApplicant, accepted), /unauthorized issuer/);
  const later = f.admit(scheduler, commission);
  const pending = f.issue(applicant, accepted);
  assert.throws(() => f.issue(scheduler, later), /terminal outcome pending/);
  assert.deepEqual(f.select('admission').map(event => event.sdk), [slots.A, 0]);
  assert.deepEqual(f.select('permit'), [pending]);
  f.send(pending);
  f.settle(f.deliver(pending));
  assert.equal(f.issue(scheduler, later).admission, later.sequence);
  assert.throws(() => f.issue(applicant, accepted), /permit already consumed/);
});

for (const [control, apply] of [
  ['stop', f => f.stop()],
  ['revocation', f => f.revoke(command.subject)],
]) {
  test(`FR00-134 B-1 ${control} preceding admission rejects the command and precharge`, () => {
    const f = fixture();
    apply(f);
    assert.throws(() => f.admit(applicant, command), /control already effective/);
    assert.deepEqual(f.select('admission'), []);
    assert.deepEqual(f.select('permit'), []);
    assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
  });

  test(`FR00-134 B-1 ${control} after admission freezes before the permit`, () => {
    const f = fixture();
    const accepted = f.admit(applicant, command);
    assert.ok(accepted.sequence < apply(f).sequence);
    assert.throws(() => f.issue(applicant, accepted), /control already effective/);
    assert.deepEqual(f.select('admission'), [accepted]);
    assert.deepEqual(f.select('permit'), []);
    assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
  });
}

test('FR00-134 B-1 stop observed after send intent prevents the first transport handoff', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  assert.throws(() => f.send(permit, { observeBeforeHandoff() {
    assert.equal(f.counts.firstSends, 0);
    return [f.stop()];
  } }), /control already effective/);
  assert.ok(permit.sequence < f.select('send-intent')[0].sequence);
  assert.ok(f.select('send-intent')[0].sequence < f.select('stop')[0].sequence);
  assert.throws(() => f.deliver(permit), /already delivered or absent/);
  assert.throws(() => f.send(permit), /no live permit handoff/);
  assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
  assert.deepEqual(f.select('permit'), [permit]);
  assert.throws(() => f.sealStopped(), /in-flight not reconciled/);
});

test('FR00-134 B-1 one original attempt can arrive after stop and the second stage waits for its outcome', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  f.send(permit);
  const stopped = f.stop();
  assert.ok(f.select('send-intent')[0].sequence < stopped.sequence);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 0 });
  assert.throws(() => f.sealStopped(), /in-flight not reconciled/);
  const receipt = f.deliver(permit);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.throws(() => f.send(permit), /no live permit handoff/);
  assert.throws(() => f.deliver(permit), /original attempt already delivered/);
  assert.throws(() => f.sealStopped(), /in-flight not reconciled/);
  const settled = f.settle(receipt);
  const cleared = f.sealStopped();
  assert.deepEqual(cleared, { type: 'stop-cleared', sequence: settled.sequence + 1, stop: stopped.sequence });
  assert.equal(f.commits.fee, command.key);
  assert.deepEqual(f.commits.notices, [command.subject, 'synthetic-owner']);
});

test('FR00-134 B-1 stop unobserved during handoff can precede the first transport send', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  f.send(permit, { observeBeforeHandoff() {
    f.stop();
    assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
    return [];
  } });
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 0 });
  assert.throws(() => f.send(permit), /no live permit handoff/);
  assert.throws(() => f.sealStopped(), /in-flight not reconciled/);
  f.settle(f.deliver(permit));
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.equal(f.sealStopped().stop, f.select('stop')[0].sequence);
});

test('FR00-134 B-1 lost permit acknowledgement consumes the permit and stale or missing authority cannot resume it', () => {
  const f = fixture();
  const oldSnapshot = controlledAnchor();
  const oldRecord = f.independent.read(window);
  assert.equal(oldSnapshot.advance(null, oldRecord.hash), true);
  oldSnapshot.publish(oldRecord.head, oldRecord.evidence);
  const accepted = f.admit(applicant, command);
  assert.throws(() => f.issue(applicant, accepted, { loseAck: true }), /permit acknowledgement lost/);
  const [permit] = f.select('permit');
  const reread = controlledAnchor(f.independent.directory);
  f.bind({ reader: reread, fresh: true, isolatedExecutor: true });
  assert.throws(() => f.issue(applicant, accepted), /permit already consumed/);
  assert.throws(() => f.send(permit), /no live permit handoff/);
  assert.equal(oldSnapshot.read(window).receipts, undefined);
  for (const state of [
    { reader: oldSnapshot, fresh: false, isolatedExecutor: true },
    { reader: reread, fresh: true, isolatedExecutor: false },
    { reader: null, fresh: true, isolatedExecutor: true },
  ]) {
    f.bind(state);
    assert.throws(() => f.issue(applicant, accepted), /authority unavailable or stale/);
    assert.throws(() => f.admit(scheduler, commission), /authority unavailable or stale/);
  }
  assert.deepEqual(f.select('admission'), [accepted]);
  assert.deepEqual(f.select('permit'), [permit]);
  assert.deepEqual(f.select('settled'), []);
  assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
});

for (const rollback of [true, false]) {
  test(`FR00-134 B-1 response loss after ${rollback ? 'rollback' : 'commit'} freezes and R requires independent proof`, () => {
    const f = fixture();
    const permit = f.issue(applicant, f.admit(applicant, command));
    f.send(permit);
    assert.equal(f.deliver(permit, { rollback, loseResponse: true }), undefined);
    assert.throws(() => f.issue(applicant, f.admit(applicant, command)), /permit already consumed/);
    assert.throws(() => f.admit(scheduler, commission), /terminal outcome pending/);
    assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
    assert.equal(f.commits.fee, rollback ? null : command.key);
    assert.equal(f.commits.commission, null);
    assert.equal(f.commits.receipts.length, rollback ? 0 : 1);
    assert.equal(f.commits.notices.length, rollback ? 0 : 2);
    assert.equal(f.select('admission')[0].sdk, slots.A);
    assert.deepEqual(f.select('permit'), [permit]);
    assert.deepEqual(f.select('settled'), []);
    const receipt = f.inspectTerminal(permit);
    assert.throws(() => f.settle({ ...receipt, outcome: 'forged' }), /terminal evidence/);
    f.settle(receipt);
    const beforeRead = f.independent.read(window);
    assert.throws(() => f.readResult({ ...reader, approved: false }, command, permit.sequence), /result read unavailable/);
    assert.throws(() => f.readResult(reader, { ...command, feeObject: 'wrong-fee' }, permit.sequence), /result read unavailable/);
    assert.deepEqual(f.readResult(reader, command, permit.sequence), receipt);
    assert.deepEqual(f.independent.read(window), beforeRead);
    assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  });
}

test('FR00-134 B-1 role, executor generation, evidence freshness and PG execution window fail closed', () => {
  const f = fixture();
  assert.throws(() => f.admit({ ...applicant, role: 'R' }, command), /unauthorized command/);
  assert.throws(() => f.admit(applicant, commission), /unauthorized command/);
  const accepted = f.admit(applicant, command);
  assert.throws(() => f.issue(applicant, accepted, { now: evidence.validUntil }), /CAPACITY_EVIDENCE/);

  for (const charges of [{ cash: 0.01 }, { otherPoints: 193 }]) {
    f.publishCosts({ ...evidence, charges: { ...evidence.charges, ...charges } });
    assert.throws(() => f.issue(applicant, accepted), /EXTRA_COST/);
  }
  f.publishCosts({ ...evidence, additionalWindows: [{ from: 3_000_000, through: 3_000_001 }] });
  assert.throws(() => f.issue(applicant, accepted), /PG_SEGMENTS/);
  assert.deepEqual(f.select('permit'), []);
  f.publishCosts(evidence);

  const permit = f.issue(applicant, accepted);
  assert.throws(() => f.send(permit, { caller: { ...executor, generation: 0 } }), /unauthorized executor generation/);
  f.send(permit);
  assert.throws(() => f.deliver(permit, { now: window.through }), /PG execution window expired/);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 0 });
  assert.equal(f.commits.receipts.length, 0);
  assert.deepEqual(f.select('settled'), []);
});

test('FR00-134 B-1 evidence expiring after permit issuance prevents send intent and transport', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  assert.throws(() => f.send(permit, { now: evidence.validUntil }), /CAPACITY_EVIDENCE/);
  assert.deepEqual(f.select('permit'), [permit]);
  assert.deepEqual(f.select('send-intent'), []);
  assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
});
