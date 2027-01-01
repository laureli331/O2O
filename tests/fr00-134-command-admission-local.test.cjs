'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { slots } = require('../tools/fr00-116-repair-limits.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { evidence, window } = require('./helpers/fr00-128-worker.cjs');

const { fixture, command, commission, scans, applicant, secondApplicant, scheduler, executor, reader, sameBinding } =
  require('./helpers/fr00-134-admission.cjs');

test('FR00-134 read grants stay bound to the pending decision, trade and one ordered attempt', async () => {
  const f = fixture(command, 'trade');
  const accepted = f.admit(applicant, command);
  const [b1, b2] = scans.map(scan => f.admit(scheduler, scan));
  const permit = f.issue(applicant, accepted);
  const deferred = async () => ({ status: 'deferred' });
  const denied = () => assert.fail('unauthorized business dispatch');
  await assert.rejects(f.scan(scheduler, b1, 'trade', denied), /outside decision window/);
  f.send(permit);
  await assert.rejects(f.scan(scheduler, b2, 'trade', denied), /wrong scan order/);
  await assert.rejects(f.scan(scheduler, b1, 'other', denied), /unauthorized scan/);
  await assert.rejects(f.scan(applicant, b1, 'trade', denied), /unauthorized scan/);
  await assert.rejects(f.scan(scheduler, { ...b1, request: { ...b1.request, digest: 'other' } }, 'trade', denied),
    { code: 'ERR_ASSERTION' });
  await assert.rejects(f.scan(scheduler, b1, 'trade', denied, evidence.validUntil), /CAPACITY_EVIDENCE/);
  assert.deepEqual(f.select('scan-start'), []);
  const first = f.scan(scheduler, b1, 'trade', deferred);
  await assert.rejects(f.scan(scheduler, b1, 'trade', denied), /scan already consumed/);
  await first;
  await assert.rejects(f.scan(scheduler, b1, 'trade', denied), /scan already consumed/);
  assert.throws(() => f.admit(scheduler, commission), /terminal outcome pending/);
  await f.scan(scheduler, b2, 'trade', deferred);
  const result = f.deliver(permit);
  assert.throws(() => f.admit(scheduler, commission), /terminal outcome pending/);
  f.settle(result);
  await assert.rejects(f.scan(scheduler, b2, 'trade', denied), /outside decision window/);
  assert.deepEqual(f.select('scan-start').map(row => [row.request.requestId, row.limit]), [['B1', 16], ['B2', 16]]);
  assert.deepEqual(f.select('permit'), [permit]);
});

test('FR00-134 a read grant cannot be used after revocation or an expired window', async () => {
  const f = fixture(command, 'trade');
  const accepted = f.admit(applicant, command);
  const probe = f.admit(scheduler, scans[0]);
  f.send(f.issue(applicant, accepted));
  await assert.rejects(f.scan(scheduler, probe, 'trade', async (_, verify) => {
    verify();
    assert.throws(() => verify(evidence.validUntil), /CAPACITY_EVIDENCE/);
    f.revoke(scheduler.subject);
    verify();
    assert.fail('revoked scan continued');
  }), /control already effective/);
  assert.equal(f.select('scan-start').length, 1);
  assert.deepEqual(f.select('scan-deferred'), []);
  assert.throws(() => f.admit(scheduler, commission), /control already effective/);
});

function boundScans() {
  const f = fixture(command, 'trade', { bindScanResult: true });
  const accepted = f.admit(applicant, command);
  const [b1, b2] = scans.map(scan => f.admit(scheduler, scan));
  const permit = f.issue(applicant, accepted);
  f.send(permit);
  return { f, b1, b2, permit };
}

test('FR00-134 bound scan confirms exactly one receiver result', async () => {
  const { f, b1 } = boundScans();
  const result = await f.scan(scheduler, b1, 'trade', async (grant, _verify, receive) => {
    const denied = () => assert.fail('unauthorized evaluation');
    await assert.rejects(receive({ ...executor, principal: 'other' }, denied), /unauthorized scan executor/);
    await assert.rejects(receive({ ...executor, generation: 0 }, denied), /unauthorized scan executor/);
    const proof = await receive(executor, async () => ({ status: 'deferred' }));
    assert.deepEqual(proof.grant, grant);
    await assert.rejects(receive(executor, denied), /scan already received/);
    return proof;
  });
  assert.deepEqual(f.select('scan-deferred')[0].proof, result);
});

test('FR00-134 bound scan rejects a status without receiver evidence', async () => {
  const { f, b1 } = boundScans();
  let unusedReceive;
  await assert.rejects(f.scan(scheduler, b1, 'trade', async (_grant, _verify, receive) => {
    unusedReceive = receive;
    return { status: 'deferred' };
  }), /unconfirmed/);
  await assert.rejects(unusedReceive(executor, assert.fail), /unauthorized scan executor/);
  assert.deepEqual(f.select('scan-deferred'), []);
});

const wrongScanBindings = {
  permit: grant => ({ ...grant, sequence: grant.sequence + 1 }),
  decision: grant => ({ ...grant, decisionAttempt: grant.decisionAttempt + 1 }),
  trade: grant => ({ ...grant, tradeId: 'other' }),
  key: grant => ({ ...grant, request: { ...grant.request, key: 'other' } }),
  request: grant => ({ ...grant, request: { ...grant.request, requestId: 'other' } }),
  digest: grant => ({ ...grant, request: { ...grant.request, digest: 'other' } }),
  actor: grant => ({ ...grant, request: { ...grant.request, subject: 'other' } }),
  executor: grant => ({ ...grant, principal: 'other' }),
  generation: grant => ({ ...grant, generation: grant.generation + 1 }),
  host: grant => ({ ...grant, host: 'other' }),
  batch: grant => ({ ...grant, batchId: 'other' }),
  environment: grant => ({ ...grant, environmentId: 'other' }),
};

test('FR00-134 bound scan rejects each mismatched receiver result', async () => {
  for (const [field, change] of Object.entries(wrongScanBindings)) {
    const { f, b1 } = boundScans();
    await assert.rejects(f.scan(scheduler, b1, 'trade', async (_grant, _verify, receive) => {
      const proof = await receive(executor, async () => ({ status: 'deferred' }));
      return { ...proof, grant: change(proof.grant) };
    }), /unconfirmed/, field);
    assert.deepEqual(f.select('scan-deferred'), [], field);
  }
});

test('FR00-134 restart recovers only the exact stored scan result and keeps the freeze', async () => {
  const { f, b1, b2, permit } = boundScans();
  const originalReader = { role: 'R', approved: true, subject: scheduler.subject };
  await assert.rejects(f.scan(scheduler, b1, 'trade', async (_grant, _verify, receive) => {
    const proof = await receive(executor, async () => ({ status: 'deferred' }));
    f.bind({ reader: controlledAnchor(f.independent.directory), fresh: true, isolatedExecutor: true });
    await assert.rejects(receive(executor, assert.fail), /unauthorized scan executor/);
    return proof;
  }), /unconfirmed/);
  const [original] = f.select('scan-start');
  assert.throws(() => f.lookupScan({ ...originalReader, subject: applicant.subject }, original), /unavailable/);
  assert.throws(() => f.lookupScan({ ...originalReader, approved: false }, original), /unavailable/);
  for (const change of Object.values(wrongScanBindings)) {
    assert.throws(() => f.lookupScan(originalReader, change(original)), /unavailable/);
  }
  const journal = f.independent.read(window);
  assert.deepEqual(f.lookupScan(originalReader, original), { type: 'scan-result', grant: original, status: 'deferred' });
  assert.deepEqual(f.independent.read(window), journal);
  await assert.rejects(f.scan(scheduler, b1, 'trade', assert.fail), /already consumed/);
  await assert.rejects(f.scan(scheduler, b2, 'trade', assert.fail), /wrong scan order/);
  f.settle(f.deliver(permit, { rollback: true }));
  assert.throws(() => f.admit(scheduler, commission), /terminal outcome pending/);
  f.stop();
  assert.throws(() => f.sealStopped(), /in-flight not reconciled/);
  f.revoke(scheduler.subject);
  assert.throws(() => f.lookupScan(originalReader, original), /unavailable/);
});

test('FR00-134 received scan with no stored result stays unknown across restart', async () => {
  const { f, b1 } = boundScans();
  await assert.rejects(f.scan(scheduler, b1, 'trade', (_grant, _verify, receive) =>
    receive(executor, async () => { throw new Error('receiver interrupted'); })), /receiver interrupted/);
  f.bind({ reader: controlledAnchor(f.independent.directory), fresh: true, isolatedExecutor: true });
  const [original] = f.select('scan-start');
  assert.throws(() => f.lookupScan({ role: 'R', approved: true, subject: scheduler.subject }, original), /unavailable/);
  await assert.rejects(f.scan(scheduler, b1, 'trade', assert.fail), /already consumed/);
  assert.deepEqual(f.select('scan-deferred'), []);
});

for (const control of ['stop', 'revoke-scheduler', 'revoke-applicant', 'unknown']) {
  test('FR00-134 read grants freeze on ' + control, async () => {
    const f = fixture(command, 'trade');
    const accepted = f.admit(applicant, command);
    const [b1, b2] = scans.map(scan => f.admit(scheduler, scan));
    const permit = f.issue(applicant, accepted);
    f.send(permit);
    if (control === 'stop') f.stop();
    if (control === 'revoke-scheduler') f.revoke(scheduler.subject);
    if (control === 'revoke-applicant') f.revoke(applicant.subject);
    if (control === 'unknown') {
      await assert.rejects(f.scan(scheduler, b1, 'trade', async () => ({ status: 'unknown' })), /unconfirmed/);
      await assert.rejects(f.scan(scheduler, b1, 'trade', assert.fail), /already consumed/);
      assert.throws(() => f.settle(f.deliver(permit)), /overlap scans incomplete/);
    }
    await assert.rejects(f.scan(scheduler, b2, 'trade', assert.fail), /control already effective|wrong scan order/);
    assert.throws(() => f.admit(scheduler, commission), /control already effective|terminal outcome pending/);
    assert.deepEqual(f.select('scan-deferred'), []);
    assert.equal(f.commits.commission, null);
  });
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

for (const stage of ['issued', 'queued']) {
  test(`FR00-134 B-1 a second process freezes the old executor at ${stage} across business recovery`, async t => {
    const child = fork(require.resolve('./helpers/fr00-134-recovery-worker.cjs'), [stage],
      { execArgv: [], timeout: 10_000, serialization: 'advanced' });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const exit = once(child, 'exit');
    const [before] = await once(child, 'message');
    const options = { independentDirectory: before.directory };
    const recovering = fixture(command, undefined, options);
    const latest = recovering.independent.read(window);
    assert.deepEqual(recovering.select('permit'), [before.permit]);
    assert.equal(recovering.select('admission')[0].sdk, slots.A);
    recovering.restoreBusiness(before.snapshot);
    const frozen = recovering.independent.read(window);
    assert.deepEqual(frozen.receipts.slice(0, -1), latest.receipts);
    assert.equal(frozen.receipts.at(-1).type, 'recovery-freeze');
    assert.equal(frozen.receipts.at(-1).sequence, latest.receipts.length + 1);

    const response = once(child, 'message');
    child.send('resume');
    const [after] = await response;
    assert.deepEqual(await exit, [0, null]);
    assert.equal(after.rejection, 'business recovery frozen');
    assert.deepEqual(after.counts, before.counts);
    assert.deepEqual(after.counts, { firstSends: stage === 'queued' ? 1 : 0, pgTakes: 0 });
    const restarted = fixture(command, undefined, options);
    assert.throws(() => restarted.admit(secondApplicant, command), /business recovery frozen/);
    assert.throws(() => restarted.issue(applicant, restarted.select('admission')[0]), /business recovery frozen/);
    assert.deepEqual(restarted.independent.read(window), frozen);
  });
}

test('FR00-134 B-1 recovery after send intent blocks handoff even when the executor missed the notification', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  const snapshot = f.snapshotBusiness();
  const permit = f.issue(applicant, accepted);
  const recovering = fixture(command, undefined, { independentDirectory: f.independent.directory });
  assert.throws(() => f.send(permit, { observeBeforeHandoff() {
    recovering.restoreBusiness(snapshot);
    return [];
  } }), /business recovery frozen/);
  assert.deepEqual(f.independent.read(window).receipts.map(event => event.type),
    ['admission', 'permit', 'send-intent', 'recovery-freeze']);
  assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
  assert.throws(() => f.deliver(permit), /business recovery frozen/);
  assert.throws(() => f.issue(applicant, accepted), /business recovery frozen/);
  assert.deepEqual(f.select('settled'), []);
});

test('FR00-134 B-1 a reader redirected to a different journal cannot reopen the batch', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  const snapshot = f.snapshotBusiness();
  const stale = controlledAnchor();
  const old = f.independent.read(window);
  stale.advance(null, old.hash);
  stale.publish(old.head, old.evidence);
  stale.acceptSend(() => accepted);
  f.issue(applicant, accepted);
  f.restoreBusiness(snapshot);
  f.bind({ reader: stale, fresh: true, isolatedExecutor: true });
  assert.throws(() => f.issue(applicant, accepted), /authority unavailable or stale/);
  assert.deepEqual(stale.read(window).receipts, [accepted]);
  assert.equal(f.select('permit').length, 1);
  assert.equal(f.select('recovery-freeze').length, 1);
  assert.deepEqual(f.counts, { firstSends: 0, pgTakes: 0 });
});

test('FR00-134 B-1 business restore before permit issuance rejects the old executor and a queued attempt', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  const snapshot = f.snapshotBusiness();
  const permit = f.issue(applicant, accepted);
  f.send(permit);
  const latest = f.independent.read(window);
  f.restoreBusiness(snapshot);
  f.bind({ reader: controlledAnchor(f.independent.directory), fresh: true, isolatedExecutor: true });

  assert.throws(() => f.send(permit, { caller: executor }), /no live permit handoff/);
  assert.throws(() => f.deliver(permit), /business recovery frozen/);
  assert.throws(() => f.issue(applicant, accepted), /business recovery frozen/);
  assert.throws(() => f.admit(secondApplicant, command), /business recovery frozen/);
  assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 0 });
  assert.deepEqual(f.select('permit'), [permit]);
  assert.deepEqual(f.select('settled'), []);
  assert.equal(f.select('admission')[0].sdk, slots.A);
  assert.deepEqual(f.independent.read(window).receipts.slice(0, -1), latest.receipts);
});

test('FR00-134 B-1 restoring a business snapshot without the committed receipt keeps both hosts frozen', () => {
  const f = fixture();
  const accepted = f.admit(applicant, command);
  const snapshot = f.snapshotBusiness();
  const permit = f.issue(applicant, accepted);
  f.send(permit);
  f.deliver(permit, { loseResponse: true });
  const receipt = f.inspectTerminal(permit);
  f.settle(receipt);
  const latest = f.independent.read(window);
  assert.deepEqual(f.readResult(reader, command, permit.sequence), receipt);
  f.restoreBusiness(snapshot);
  f.bind({ reader: controlledAnchor(f.independent.directory), fresh: true, isolatedExecutor: true });

  assert.deepEqual(f.commits, { fee: null, commission: null, receipts: [], notices: [] });
  assert.equal(f.inspectTerminal(permit), undefined);
  assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
  assert.throws(() => f.send(permit), /no live permit handoff/);
  assert.throws(() => f.issue(applicant, accepted), /business recovery frozen/);
  assert.throws(() => f.admit(scheduler, commission), /business recovery frozen/);
  assert.throws(() => f.admit(secondApplicant, command), /business recovery frozen/);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.deepEqual(f.independent.read(window).receipts.slice(0, -1), latest.receipts);
});

test('FR00-134 B-1 recovery rejects a business result without independent settlement', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  f.send(permit);
  f.deliver(permit, { loseResponse: true });
  const snapshot = f.snapshotBusiness();
  const receipt = f.inspectTerminal(permit);
  f.restoreBusiness(snapshot);
  f.bind({ fresh: true, isolatedExecutor: true });
  assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
  assert.throws(() => f.settle(receipt), /business recovery frozen/);
  assert.deepEqual(f.select('settled'), []);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
});

test('FR00-134 B-1 restored receipt requires exact binding and current authority for read-only recovery', () => {
  const f = fixture();
  const permit = f.issue(applicant, f.admit(applicant, command));
  f.send(permit);
  f.deliver(permit, { loseResponse: true });
  const receipt = f.inspectTerminal(permit);
  const snapshot = f.snapshotBusiness();
  f.settle(receipt);
  const latest = f.independent.read(window);
  f.restoreBusiness(snapshot);
  assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
  f.bind({ reader: controlledAnchor(f.independent.directory), fresh: true, isolatedExecutor: true });
  for (const field of ['subject', 'feeObject', 'operation', 'key', 'requestId', 'digest']) {
    assert.throws(() => f.readResult(reader, { ...command, [field]: 'other' }, permit.sequence), /result read unavailable/);
  }
  assert.throws(() => f.readResult({ ...reader, subject: 'other' }, command, permit.sequence), /result read unavailable/);
  assert.throws(() => f.readResult(reader, command, permit.sequence + 1), /result read unavailable/);
  assert.deepEqual(f.readResult(reader, { ...command }, permit.sequence), receipt);
  snapshot.commits.receipts[0] = { ...receipt, digest: 'conflicting-payload' };
  f.restoreBusiness(snapshot);
  f.bind({ fresh: true, isolatedExecutor: true });
  assert.throws(() => f.readResult(reader, command, permit.sequence), /result read unavailable/);
  assert.throws(() => f.admit(scheduler, commission), /business recovery frozen/);
  assert.deepEqual(f.independent.read(window).receipts.slice(0, -1), latest.receipts);
  assert.deepEqual(f.counts, { firstSends: 1, pgTakes: 1 });
  assert.equal(f.commits.commission, null);
});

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
