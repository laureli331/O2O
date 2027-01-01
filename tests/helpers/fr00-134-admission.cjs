'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { capacityGuard } = require('../../tools/fr00-117-repair-capacity.cjs');
const { slots } = require('../../tools/fr00-116-repair-limits.cjs');
const { controlledAnchor } = require('./fr00-114-anchor.cjs');
const { entry, evidence, head, window } = require('./fr00-128-worker.cjs');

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

function sameBinding(left, right) {
  const fields = ['subject', 'feeObject', 'operation', 'key', 'requestId'];
  return fields.every(field => left[field] === right[field]);
}

// The FR00-128 fixture supplies real same-host file coordination. This additional
// model uses its ordered journal, a controllable transport and a fake PG transaction.
// Identity, fencing and terminal proofs here are inputs for counterexamples.
function fixture(decision = command, tradeId, { bindScanResult = false, independentDirectory } = {}) {
  const finalScan = { ...commission, feeObject: decision.feeObject };
  const probes = scans.map(scan => ({ ...scan, feeObject: decision.feeObject }));
  const manifest = new Map([decision, ...probes, finalScan].map(request => [request.key, request]));
  const independent = controlledAnchor(independentDirectory);
  if (independentDirectory) {
    const record = independent.read(window);
    assert.deepEqual(record.head.window, window);
    assert.equal(record.evidence.tradeId, entry.tradeId);
  } else {
    assert.equal(independent.advance(null, 'synthetic-admission'), true);
    independent.publish(head, evidence);
  }
  let scanReceiver = bindScanResult ? controlledAnchor() : null;
  scanReceiver?.advance(null, 'synthetic-scan-receiver');
  let authority = independent;
  let current = true;
  let isolated = true;
  const queue = new Map();
  let issuedToExecutor = new WeakSet();
  let scanHost = {};
  let business = new Map();
  let commits = { fee: null, commission: null, receipts: [], notices: [] };
  const counts = { firstSends: 0, pgTakes: 0 };
  const verifyCapacity = capacityGuard(entry.tradeId);

  function hasCurrentAuthority() {
    return current && isolated && authority?.directory === independent.directory;
  }

  function requireCurrent() {
    if (!hasCurrentAuthority()) throw new Error('authority unavailable or stale');
  }

  const frozen = events => events.some(event => event.type === 'recovery-freeze');
  function requireWritable(events) {
    if (frozen(events)) throw new Error('business recovery frozen');
  }

  function append(decide) {
    requireCurrent();
    return authority.acceptSend(record => {
      const events = record.receipts ?? [];
      requireWritable(events);
      return { ...decide(record, events), sequence: events.length + 1 };
    });
  }

  const select = type => (independent.read(window).receipts ?? []).filter(event => event.type === type);
  const pending = events => events.find(event => event.type === 'permit' &&
    !events.some(other => other.type === 'settled' && other.attempt === event.sequence));
  const pendingScan = events => events.some(event => event.type === 'scan-start' &&
    !events.some(end => end.type === 'scan-deferred' && end.attempt === event.sequence));

  function scanProof(grant) {
    return (scanReceiver?.read(window).receipts ?? []).find(record =>
      record.type === 'scan-result' && isDeepStrictEqual(record.grant, grant));
  }

  function lookupScan(identity, original) {
    if (!scanReceiver || !hasCurrentAuthority() || identity.role !== 'R' ||
        identity.approved !== true) throw new Error('scan result unavailable');
    const events = authority.read(window).receipts ?? [];
    const grant = events.find(event => event.type === 'scan-start' && isDeepStrictEqual(event, original));
    if (!grant || grant.request.subject !== identity.subject ||
        events.some(event => event.type === 'revoke' && event.subject === identity.subject)) {
      throw new Error('scan result unavailable');
    }
    const proof = scanProof(grant);
    if (!proof) throw new Error('scan result unavailable');
    return proof;
  }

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
        if (pending(events) || pendingScan(events)) {
          throw new Error('terminal outcome pending');
        }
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
        if (!sameBinding(admission.request, finalScan)) throw new Error('overlap probe outside pending window');
        const confirmed = events.some(event => event.type === 'settled' &&
          sameBinding(event.receipt, decision) && event.receipt.outcome === 'committed');
        if (!confirmed) throw new Error('B3 requires a confirmed A commit');
      }
      return { type: 'permit', admission: admission.sequence, request: admission.request, ...executor };
    });
    if (loseAck) throw new Error('permit acknowledgement lost');
    issuedToExecutor.add(permit);
    return permit;
  }

  // Only the local overlap experiment supplies a trade binding. A read grant is
  // consumed before dispatch and cannot be used as an execution permit.
  async function scan(identity, admission, target, invoke, now = 1) {
    const index = probes.findIndex(probe => sameBinding(probe, admission.request));
    if (!tradeId || tradeId !== target || index < 0 || identity.role !== 'B' ||
        identity.subject !== scheduler.subject || identity.host !== admission.host) {
      throw new Error('unauthorized scan');
    }
    const start = append((record, events) => {
      requireOpen(events, identity.subject);
      requireCapacity(record, events, now);
      assert.deepEqual(events.find(event => event.sequence === admission.sequence), admission);
      const active = pending(events);
      if (!active || !sameBinding(active.request, decision) ||
          !events.some(event => event.type === 'send-intent' && event.attempt === active.sequence)) {
        throw new Error('outside decision window');
      }
      requireOpen(events, decision.subject);
      const started = events.filter(event => event.type === 'scan-start');
      if (started.some(event => event.admission === admission.sequence)) throw new Error('scan already consumed');
      if (index !== started.length || events.filter(event => event.type === 'scan-deferred').length !== index) {
        throw new Error('wrong scan order');
      }
      return { type: 'scan-start', admission: admission.sequence, request: structuredClone(admission.request),
        tradeId, decisionAttempt: active.sequence, limit: slots[admission.request.requestId],
        ...(scanReceiver && { ...executor, host: admission.host, environmentId: window.environmentId, batchId: window.batchId }) };
    });
    const verify = (at = now) => {
      requireCurrent();
      const record = authority.read(window);
      const events = record.receipts ?? [];
      requireWritable(events);
      requireOpen(events, identity.subject);
      requireOpen(events, decision.subject);
      requireCapacity(record, events, at);
      if (pending(events)?.sequence !== start.decisionAttempt ||
          events.some(event => event.type === 'scan-deferred' && event.attempt === start.sequence)) {
        throw new Error('outside decision window');
      }
      assert.deepEqual(events.find(event => event.sequence === start.sequence), start);
    };
    const handlingHost = scanHost;
    let accepting = true;
    const receive = scanReceiver && (async (caller, evaluate, at = now) => {
      if (!accepting || handlingHost !== scanHost || caller.principal !== start.principal || caller.generation !== start.generation) {
        throw new Error('unauthorized scan executor');
      }
      verify(at);
      scanReceiver.acceptSend(record => {
        if (record.receipts?.some(event => event.grant.sequence === start.sequence)) {
          throw new Error('scan already received');
        }
        return { type: 'scan-received', grant: start };
      });
      const evaluation = await evaluate();
      if (evaluation.status !== 'deferred') throw new Error('scan outcome unconfirmed');
      return scanReceiver.acceptSend(() => ({ type: 'scan-result', grant: start, status: 'deferred' }));
    });
    let result;
    try {
      result = await invoke(structuredClone(start), verify, receive);
    } finally {
      accepting = false;
    }
    if (!result || result.status !== 'deferred' ||
        (scanReceiver && (handlingHost !== scanHost || !isDeepStrictEqual(result, scanProof(start))))) {
      throw new Error('scan outcome unconfirmed');
    }
    append((_, events) => {
      requireOpen(events, identity.subject);
      requireOpen(events, decision.subject);
      if (pending(events)?.sequence !== start.decisionAttempt) throw new Error('outside decision window');
      return { type: 'scan-deferred', attempt: start.sequence, ...(scanReceiver && { proof: result }) };
    });
    return result;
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
    requireCurrent();
    requireWritable(authority.read(window).receipts ?? []);
    counts.firstSends++;
    queue.set(permit.sequence, permit);
  }

  function deliver(permit, { rollback = false, loseResponse = false, now = 1 } = {}) {
    requireCurrent();
    requireWritable(authority.read(window).receipts ?? []);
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
      } else if (sameBinding(permit.request, finalScan)) {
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
      if (tradeId && sameBinding(receipt, decision) && receipt.outcome === 'committed' &&
          events.filter(event => event.type === 'scan-deferred').length !== probes.length) {
        throw new Error('overlap scans incomplete');
      }
      return { type: 'settled', attempt: receipt.attempt, receipt };
    });
  }

  function sealStopped() {
    return append((_, events) => {
      const stopped = events.find(event => event.type === 'stop');
      if (!stopped || pending(events) || pendingScan(events)) throw new Error('in-flight not reconciled');
      return { type: 'stop-cleared', stop: stopped.sequence };
    });
  }

  function readResult(identity, request, attempt) {
    if (!hasCurrentAuthority() || identity.role !== 'R' || identity.approved !== true ||
        identity.subject !== request.subject) throw new Error('result read unavailable');
    const events = authority.read(window).receipts ?? [];
    const terminal = events.find(event => event.type === 'settled' && event.attempt === attempt);
    const actual = business.get(attempt);
    if (events.some(event => event.type === 'revoke' && event.subject === identity.subject) ||
        !terminal || !actual?.loseResponse || !isDeepStrictEqual(terminal.receipt, actual.receipt) ||
        !sameBinding(terminal.receipt, request) || terminal.receipt.digest !== request.digest) {
      throw new Error('result read unavailable');
    }
    const receipts = commits.receipts.filter(receipt => receipt.attempt === attempt || receipt.key === request.key);
    const expected = terminal.receipt.outcome === 'committed' ? [terminal.receipt] : [];
    if (!isDeepStrictEqual(receipts, expected)) throw new Error('result read unavailable');
    return terminal.receipt;
  }

  return { independent, counts, get commits() { return commits; }, select, admit, issue, scan, stop, revoke, send, deliver, settle, sealStopped, readResult, lookupScan,
    snapshotBusiness: () => structuredClone({ business, commits }),
    restoreBusiness(snapshot) {
      // The independent journal and transport survive a business-only restore.
      // Rebinding a reader must never reopen the original execution window.
      requireCurrent();
      if (!frozen(authority.read(window).receipts ?? [])) {
        append(() => ({ type: 'recovery-freeze' }));
      }
      current = false;
      issuedToExecutor = new WeakSet();
      scanHost = {};
      ({ business, commits } = structuredClone(snapshot));
    },
    publishCosts: evidence => append(() => ({ type: 'costs', evidence })),
    inspectTerminal: permit => business.get(permit.sequence)?.receipt,
    bind({ reader = independent, fresh, isolatedExecutor }) {
      authority = reader;
      current = fresh;
      isolated = isolatedExecutor;
      issuedToExecutor = new WeakSet();
      scanHost = {};
      if (scanReceiver) scanReceiver = controlledAnchor(scanReceiver.directory);
    },
  };
}

module.exports = { fixture, command, commission, scans, applicant, secondApplicant, scheduler, executor, reader, sameBinding };
