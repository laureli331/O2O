'use strict';

const { phases, limits, calculate } = require('./fr00-98-repair-pg-budget.cjs');
const fixed = require('./fr00-116-repair-limits.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Local synthetic ledger only. One trusted directory per trial, shared by all workers.
const trial = calculate();
const sdkLimit = kind => kind === 'mutation' ? limits.mutationSdk : limits.readSdk;
const digest = value => createHash('sha256').update(value).digest('hex');
const fullPlan = { phases, limits, ...trial, digest: digest(JSON.stringify({ phases, limits })) };
const singlePhases = [phases[0], { ...phases[1], mutation: 4 }, phases.at(-1)];
const singleLimits = { ...limits, windowMinutes: 5 };
const singlePlan = {
  phases: singlePhases, limits: singleLimits,
  entries: singlePhases.reduce((sum, phase) => sum + phase.mutation + phase.read, 0),
  sdk: singlePhases.reduce((sum, phase) => sum + phase.mutation * sdkLimit('mutation') + phase.read * sdkLimit('read'), 0),
  buckets: Math.ceil(singleLimits.windowMinutes / 5) + 1,
  digest: digest(JSON.stringify({ phases: singlePhases, limits: singleLimits, recovery: 'original-request-v1',
    batch: 'confirmation-B1-B2-v1', trial: 'qualification-v1' })),
};

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function isIdentifier(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
}

// Amounts are integer hundred-thousandths of a point. Keep the full trial reserve.
function checkpoint(value, previous, cutoff) {
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  const { source, version, balance, pending, adjustment, proof, generation } = value ?? {};
  if (!isIdentifier(source) || !isIdentifier(proof) || !integer(version) || !integer(balance) ||
      !integer(pending) || !integer(adjustment) || !integer(generation) || generation === 0 || value.cutoff !== cutoff) {
    throw new Error('REPAIR_TRIAL_SNAPSHOT');
  }
  const next = { source, version, cutoff, balance, pending, adjustment, proof, generation };
  if (!previous) {
    if (version !== 1 || adjustment !== 0) throw new Error('REPAIR_TRIAL_SNAPSHOT');
  } else if (version === previous.version) {
    if (JSON.stringify(previous) !== JSON.stringify(next)) throw new Error('REPAIR_TRIAL_SNAPSHOT');
  } else if (generation !== previous.generation || source !== previous.source || version !== previous.version + 1 || cutoff < previous.cutoff ||
      proof === previous.proof || previous.balance - adjustment !== balance ||
      balance - pending > previous.balance - previous.pending) {
    throw new Error('REPAIR_TRIAL_SNAPSHOT');
  }
  if (balance - pending < model(true).estimate * 100_000) throw new Error('REPAIR_TRIAL_BALANCE');
  return next;
}

function billingWindow(value) {
  check(value && [value.batchId, value.environmentId, value.instanceId].every(isIdentifier) &&
    typeof value.buildDigest === 'string' && /^[a-f0-9]{64}$/.test(value.buildDigest) &&
    [value.from, value.through, value.segmentOrigin].every(time => Number.isSafeInteger(time) && time >= 0) &&
    value.segmentOrigin < 300_000 && value.through > value.from && value.through - value.from <= 45 * 60_000,
  'REPAIR_TRIAL_BILLING_WINDOW');
  const { batchId, environmentId, instanceId, buildDigest, from, through, segmentOrigin } = value;
  return { batchId, environmentId, instanceId, buildDigest, from, through, segmentOrigin };
}

function create(directory, startedAt, plan, tradeId, anchor, rows, window) {
  check(Number.isSafeInteger(startedAt) && startedAt >= 0, 'invalid clock');
  if (plan === singlePlan) check(isIdentifier(tradeId), 'missing trial trade');
  if (rows) check(anchor && /^[a-f0-9]{64}$/.test(rows.digest) && isIdentifier(rows.requestId), 'invalid row manifest');
  if (window !== undefined) {
    window = billingWindow(window);
    check(anchor && rows && window.from <= startedAt && startedAt < window.through, 'REPAIR_TRIAL_BILLING_WINDOW');
  }
  const header = JSON.stringify({ plan: plan.digest, startedAt, tradeId, anchored: anchor ? true : undefined, window,
    rows: rows && { digest: rows.digest, requestId: rows.requestId, slots: fixed.slots } });
  fs.writeFileSync(path.join(directory, 'trial.jsonl'), header + '\n', { flag: 'wx', flush: true });
  if (anchor) check(anchor.advance(null, digest(header)) === true, 'anchor initialization failed');
}

function read(directory, plan, anchor, guarded = false) {
  // Check the independent entry before either store, including completion after a stop.
  anchor?.assertActive?.();
  const lines = fs.readFileSync(path.join(directory, 'trial.jsonl'), 'utf8').split('\n');
  check(lines.pop() === '', 'incomplete ledger');
  const header = lines.shift();
  const { startedAt, plan: storedPlan, tradeId, anchored, rows, window } = JSON.parse(header);
  check(storedPlan === plan.digest && Number.isSafeInteger(startedAt), 'invalid ledger');
  check(Boolean(anchored) === Boolean(anchor), 'anchor mode mismatch');
  const state = { startedAt, lastAt: startedAt, hash: digest(header), entries: [], pending: [], frozen: false };
  if (window !== undefined) state.window = billingWindow(window);
  if (plan === singlePlan) {
    check(isIdentifier(tradeId), 'missing trial trade');
    state.tradeId = tradeId;
    if (rows) {
      check(anchor && JSON.stringify(rows.slots) === JSON.stringify(fixed.slots), 'trial limit mismatch');
      state.rows = rows;
      state.attempted = [];
    }
    state.unknownIds = [];
  }
  for (const line of lines) {
    const { event, previous, hash } = JSON.parse(line);
    check(previous === state.hash && hash === digest(previous + JSON.stringify(event)), 'invalid ledger');
    state.hash = hash;
    state.lastAt = event.at;
    if (event.reserve) {
      if (event.boundScans) state.scanReservation = { hash, ...event.boundScans };
      if (state.window) {
        check(Number.isSafeInteger(event.cutoff) && event.cutoff >= (state.cutoff ?? 0) && event.cutoff <= event.at,
          'REPAIR_TRIAL_CAPACITY_EVIDENCE');
        state.cutoff = event.cutoff;
        state.occupiedStarts = event.occupiedStarts;
        if (event.snapshot) state.snapshot = checkpoint(event.snapshot, state.snapshot, event.cutoff);
        else state.legacySnapshot = true;
      }
      state.entries.push(...event.reserve);
      state.pending = event.reserve;
    } else {
      state.pending = [];
      state.frozen ||= event.unknown;
      if (plan === singlePlan) state.unknownIds.push(...event.unknownIds);
      if (state.rows && event.attempted) state.attempted.push(...event.attempted);
    }
  }
  if (anchor) {
    anchor.assertBinding?.(state.window, state.tradeId, state.rows?.digest);
    // The guarded response must bind the same digest to the current control and capacity evidence.
    const response = guarded && state.window ? anchor.read(state.window) : anchor.read();
    if (guarded && state.window) {
      check(response && response.hash === state.hash, 'anchor mismatch');
      state.authority = response;
    } else check(response === state.hash, 'anchor mismatch');
  }
  return state;
}

function append(directory, time, plan, transition, anchor, guarded = false) {
  const lock = path.join(directory, 'trial.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const startedRead = guarded ? time() : undefined;
    const state = read(directory, plan, anchor, guarded);
    const at = guarded ? startedRead : typeof time === 'function' ? time() : time;
    check(Number.isSafeInteger(at) && at >= state.lastAt, 'clock reversed');
    const event = { at, ...transition(state, at) };
    const previous = state.hash;
    const hash = digest(previous + JSON.stringify(event));
    // Advance first. A lost acknowledgement or a crash before the append leaves a mismatch.
    if (anchor) check(anchor.advance(previous, hash) === true, 'anchor advance failed');
    fs.appendFileSync(path.join(directory, 'trial.jsonl'), JSON.stringify({ previous, event, hash }) + '\n', { flush: true });
    return { at, startedAt: state.startedAt, hash };
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

function isScan(entry, id) {
  return entry.id === id && entry.kind === 'mutation' && entry.original?.subject === 'scheduler' &&
    entry.original.operation === 'job.formCommission' && entry.original.key === id;
}

function checkSingleBatch(entries, requests) {
  const [a, b1, b2] = requests;
  const writes = entries.filter(entry => entry.kind === 'mutation');
  if (requests.length === 3) {
    check(!writes.length && a.kind === 'mutation' && a.original?.subject === 'applicant' &&
      a.original.operation === 'fee.decide' && !['B1', 'B2', 'B3'].includes(a.id) &&
      isScan(b1, 'B1') && isScan(b2, 'B2'), 'invalid batch');
  } else if (writes.at(-1)?.triple && a.phase === 1) {
    check(requests.length === 1 && isScan(a, 'B3'), 'expected B3');
  }
}

// Reserve the entire group in one event before any worker starts.
function reserveBatch(directory, time, requests, plan, anchor, rows, requireCapacity, boundScans) {
  return append(directory, time, plan, (state, at) => {
    const { phases, limits } = plan;
    const recoveryPhase = phases.length - 1;
    check(!state.pending.length, 'unresolved reservation');
    check(Boolean(state.rows) === Boolean(rows) && state.rows?.digest === rows?.digest &&
      state.rows?.requestId === rows?.requestId, 'row manifest mismatch');
    check(Boolean(state.window) === Boolean(requireCapacity), 'REPAIR_TRIAL_BILLING_WINDOW');
    check(at - state.startedAt <= limits.windowMinutes * 60_000 - limits.timeoutSeconds * 1000, 'window exhausted');
    check(!state.legacySnapshot, 'REPAIR_TRIAL_SNAPSHOT');
    const capacity = requireCapacity?.(state.window, at, state.cutoff, state.occupiedStarts, state.snapshot, false, state.authority);
    const cutoff = capacity?.cutoff;
    if (state.window) check(Number.isSafeInteger(cutoff) && cutoff >= (state.cutoff ?? 0) && cutoff <= at,
      'REPAIR_TRIAL_CAPACITY_EVIDENCE');
    if (capacity) check(capacity.checkedAt - state.startedAt <= limits.windowMinutes * 60_000 - limits.timeoutSeconds * 1000,
      'window exhausted');
    check(Array.isArray(requests) && requests.length >= 1 && requests.length <= (plan === singlePlan ? 3 : 2), 'invalid batch');
    const phase = requests[0].phase;
    check(Number.isInteger(phase) && phases[phase], 'invalid phase');
    check(phase >= (state.entries.at(-1)?.phase ?? 0), 'phase reversed');
    check(!state.frozen || phase === recoveryPhase, 'unknown outcome');
    if (boundScans || state.scanReservation) {
      check(plan === singlePlan && state.window && isIdentifier(boundScans?.executor) &&
        Number.isSafeInteger(boundScans.generation) && boundScans.generation > 0 &&
        (requests.length === 3 || (state.scanReservation?.executor === boundScans.executor &&
          state.scanReservation.generation === boundScans.generation)), 'bound scan configuration required');
    }
    if (plan === singlePlan) checkSingleBatch(state.entries, requests);
    const entries = state.entries.slice();
    const batch = [];
    for (const { id, kind, phase: index, original, tradeId } of requests) {
      check(index === phase && ['read', 'mutation'].includes(kind), 'invalid request');
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id), 'invalid id');
      check(!entries.some(item => item.id === id), 'duplicate id');
      const used = entries.filter(item => item.phase === phase && item.kind === kind).length;
      check(used < phases[phase][kind], 'phase exhausted');
      const entry = { phase, id, kind, sdk: rows ? fixed.limit({ id, kind }, rows.requestId) : sdkLimit(kind) };
      if (requests.length === 3) entry.triple = true;
      if (plan === singlePlan) check(tradeId === state.tradeId, 'wrong trial trade');
      if (plan === singlePlan && phase === recoveryPhase) {
        const source = state.entries.find(item => item.id === original?.id && item.kind === 'mutation' &&
          state.unknownIds.includes(item.id));
        check(source && (!anchor || source.original.operation === 'fee.decide') &&
          ['subject', 'operation', 'key'].every(field => source.original[field] === original[field]),
          'recovery requires original unknown mutation');
        entry.original = source.original;
      } else if (plan === singlePlan && kind === 'mutation') {
        check(original && ['subject', 'operation', 'key'].every(field => isIdentifier(original[field])), 'missing original binding');
        const { subject, operation, key } = original;
        check(!entries.some(item => item.kind === 'mutation' && item.original.subject === subject &&
          item.original.operation === operation && item.original.key === key), 'duplicate original binding');
        entry.original = { subject, operation, key };
      }
      entries.push(entry);
      batch.push(entry);
    }
    check(entries.length <= plan.entries && entries.reduce((sum, entry) => sum + entry.sdk, 0) <= (rows ? fixed.sdk : plan.sdk), 'trial exhausted');
    const snapshot = state.window ? checkpoint(capacity.snapshot, state.snapshot, cutoff) : undefined;
    return { reserve: batch, cutoff, occupiedStarts: capacity?.occupiedStarts, snapshot,
      ...(boundScans && batch.length === 3 && { boundScans: { executor: boundScans.executor, generation: boundScans.generation } }) };
  }, anchor, Boolean(requireCapacity));
}

function finishBatch(directory, time, ids, unknown, plan, anchor, expectedHash, attempted) {
  append(directory, time, plan, (state, at) => {
    if (expectedHash) check(state.hash === expectedHash, 'reservation changed');
    check(state.pending.length && Array.isArray(ids) && ids.length === state.pending.length &&
      state.pending.every((item, index) => item.id === ids[index]), 'pending mismatch');
    if (plan === singlePlan) {
      const unknownIds = unknown(at);
      return { ids, unknown: unknownIds.length > 0, unknownIds, attempted };
    }
    check(typeof unknown === 'boolean', 'missing outcome');
    return { ids, unknown };
  }, anchor);
}

// Count attempts before dispatch. A started transaction owns its last slot until termination.
function countSdk(kind, maximum = sdkLimit(kind)) {
  check(['read', 'mutation'].includes(kind), 'invalid path');
  let remaining = maximum;
  let active = false;
  const count = action => {
    check(['start', 'read', 'write', 'commit', 'rollback'].includes(action), 'invalid action');
    check(kind === 'mutation' || action !== 'write', 'read only');
    const terminal = action === 'commit' || action === 'rollback';
    if (action === 'start') check(!active && remaining >= 2, 'no terminal reserve');
    else if (terminal) check(active, 'no transaction');
    else check(remaining > Number(active), 'sdk exhausted');
    remaining -= 1;
    if (action === 'start') active = true;
    if (terminal) active = false;
    return remaining;
  };
  count.isActive = () => active;
  return count;
}

const createLedger = (directory, startedAt) => create(directory, startedAt, fullPlan);
const readLedger = directory => read(directory, fullPlan);
const reserve = (directory, at, requests) => { reserveBatch(directory, at, requests, fullPlan); };
const finish = (directory, at, ids, unknown) => finishBatch(directory, at, ids, unknown, fullPlan);

async function runSynthetic(directory, clock, requests, work) {
  reserve(directory, clock(), requests);
  const outcomes = await Promise.allSettled(requests.map(async request => work(request, countSdk(request.kind))));
  const unknown = outcomes.some(result => result.status === 'rejected' || result.value !== 'known');
  finish(directory, clock(), requests.map(request => request.id), unknown);
  return outcomes;
}

// A sender is scoped to one admitted callback. All adapters here are synthetic.
async function runSingleTrade(directory, clock, requests, work, anchor, rows, requireCapacity, boundScans) {
  const binding = rows && { digest: rows.digest, requestId: rows.requestId };
  const batch = requests.map(({ id, phase, kind, tradeId, original }) => Object.freeze({
    id, phase, kind, tradeId, original: original && Object.freeze({ id: original.id, subject: original.subject,
      operation: original.operation, key: original.key }),
  }));
  const { at, startedAt, hash } = reserveBatch(directory, clock, batch, singlePlan, anchor, binding, requireCapacity, boundScans);
  const expiresAt = Math.min(startedAt + singleLimits.windowMinutes * 60_000, at + singleLimits.timeoutSeconds * 1000);
  let lastAt = at;
  let stopped = false;
  let ledgerError;
  function assertReservation(request, sending = false) {
    if (ledgerError) throw ledgerError;
    try {
      const state = read(directory, singlePlan, anchor, sending && Boolean(requireCapacity));
      check(state.hash === hash && state.tradeId === request.tradeId &&
        state.pending.some(item => item.id === request.id), 'reservation changed');
      return state;
    } catch (error) {
      ledgerError = error;
      throw error;
    }
  }
  function checkTime(now) {
    check(Number.isSafeInteger(now) && now >= lastAt, 'clock reversed');
    lastAt = now;
    check(now < expiresAt, 'send window exhausted');
  }

  const outcomes = await Promise.allSettled(batch.map(async request => {
    const count = countSdk(request.kind, binding && fixed.limit(request, binding.requestId));
    let closed = false;
    let uncertain = false;
    let inFlight;
    const send = async (action, transport) => {
      check(!closed, 'sender closed');
      try {
        check(!inFlight, 'send pending');
        check(typeof transport === 'function', 'missing synthetic transport');
        inFlight = Promise.resolve().then(async () => {
          const now = clock();
          checkTime(now);
          check(!stopped || action === 'rollback', 'batch stopped');
          const remaining = count(action);
          const state = anchor && assertReservation(request, true);
          if (requireCapacity) {
            const { cutoff, checkedAt, snapshot } = requireCapacity(state.window, now, state.cutoff,
              state.occupiedStarts, state.snapshot, true, state.authority);
            check(cutoff === state.cutoff, 'REPAIR_TRIAL_CAPACITY_EVIDENCE');
            check(JSON.stringify(checkpoint(snapshot, state.snapshot, cutoff)) === JSON.stringify(state.snapshot),
              'REPAIR_TRIAL_SNAPSHOT');
            checkTime(checkedAt);
          }
          return { result: await transport(request), remaining };
        });
        try {
          return await inFlight;
        } finally {
          inFlight = undefined;
        }
      } catch (error) {
        uncertain = true;
        stopped = true;
        throw error;
      }
    };

    try {
      const state = anchor && assertReservation(request);
      const result = await work(request, send, state?.scanReservation && {
        ...state.scanReservation, window: state.window, manifest: state.rows.digest, tradeId: state.tradeId,
      });
      if (inFlight) {
        await inFlight;
        throw new Error('send result not awaited');
      }
      if (result !== 'known' || uncertain || count.isActive()) {
        stopped = true;
        return 'unknown';
      }
      return result;
    } catch (error) {
      stopped = true;
      if (inFlight) await inFlight.catch(() => {});
      throw error;
    } finally {
      closed = true;
    }
  }));

  if (ledgerError) throw ledgerError;
  let expired;
  finishBatch(directory, clock, batch.map(request => request.id), now => {
    check(now >= lastAt, 'clock reversed');
    expired = now >= expiresAt;
    return batch.filter((_, index) => expired || outcomes[index].status !== 'fulfilled' ||
      outcomes[index].value !== 'known').map(request => request.id);
  }, singlePlan, anchor, hash, rows && [...rows.attempted()]);
  if (expired) return outcomes.map(result => result.status === 'fulfilled' ? { ...result, value: 'unknown' } : result);
  return outcomes;
}

// Offline review only. The verifier must attest a stopped batch and each terminal
// outcome against independent evidence. A reviewed batch never regains write capacity.
function sealPending(directory, clock, anchor, verify) {
  check(anchor && typeof verify === 'function', 'review required');
  append(directory, clock, singlePlan, state => {
    check(state.pending.length, 'no pending reservation');
    const evidence = verify(structuredClone(state));
    check(evidence?.hash === state.hash && evidence.tradeId === state.tradeId && evidence.stopped === true &&
      Array.isArray(evidence.outcomes) && evidence.outcomes.length === state.pending.length, 'incomplete review');
    const ids = state.pending.map(item => item.id);
    const unknownIds = [];
    for (const [index, entry] of state.pending.entries()) {
      const outcome = evidence.outcomes[index];
      check(outcome?.id === entry.id && isIdentifier(outcome.proofId) &&
        ['not-sent', 'rolled-back', 'committed'].includes(outcome.status), 'unverified outcome');
      if (entry.kind === 'mutation' && entry.original.operation === 'fee.decide' &&
        outcome.status === 'committed') unknownIds.push(entry.id);
    }
    return { ids, unknown: true, unknownIds, review: evidence.outcomes.map(({ id, status, proofId }) => ({ id, status, proofId })) };
  }, anchor);
}

function assertCleanup(directory, anchor, verify, rows) {
  check(anchor && typeof verify === 'function', 'cleanup review required');
  check(!fs.existsSync(path.join(directory, 'trial.lock')), 'cleanup blocked');
  const state = read(directory, singlePlan, anchor);
  check(!state.scanReservation, 'cleanup blocked');
  check(state.rows?.digest === rows?.digest, 'row manifest mismatch');
  const writes = state.entries.filter(item => item.kind === 'mutation');
  const [a, b1, b2, b3] = writes;
  check(!state.pending.length && !state.frozen && writes.length === 4 && a.triple &&
    isScan(b1, 'B1') && isScan(b2, 'B2') && isScan(b3, 'B3'), 'cleanup blocked');
  const evidence = verify(structuredClone(state));
  check(evidence?.hash === state.hash && evidence.tradeId === state.tradeId && evidence.stopped === true &&
    evidence.approved === true && isIdentifier(evidence.manifestId) && isIdentifier(evidence.proofId) &&
    Array.isArray(evidence.outcomes) && evidence.outcomes.join(',') === 'succeeded,deferred,deferred,succeeded',
    'cleanup evidence missing');
  if (rows) {
    check(evidence.manifestId === rows.digest, 'cleanup manifest mismatch');
    rows.assertCleanupKeys(evidence.keys, state.attempted);
  }
  return state.hash;
}

const singleTrade = Object.freeze({
  createLedger: (directory, startedAt, tradeId, anchor) => create(directory, startedAt, singlePlan, tradeId, anchor),
  createRowLedger: (directory, startedAt, tradeId, anchor, rows, window) => {
    check(rows, 'missing row manifest');
    create(directory, startedAt, singlePlan, tradeId, anchor, rows, window);
  },
  readLedger: (directory, anchor) => read(directory, singlePlan, anchor),
  readScanState(directory, anchor) {
    const state = read(directory, singlePlan, anchor);
    if (!state.scanReservation) return null;
    return { ...state.scanReservation, window: state.window, manifest: state.rows.digest, tradeId: state.tradeId,
      frozen: state.frozen, pendingIds: state.pending.map(entry => entry.id), unknownIds: state.unknownIds };
  },
  sealPending,
  assertCleanup,
  runSynthetic: runSingleTrade,
});

function model(singleTrade = false, projection = false) {
  const resources = { collections: 28, indexes: 4, functions: 3 };
  const count = Object.values(resources).reduce((total, n) => total + n, 0);
  // A separate proposal for one confirmation path, with identity and recovery slots.
  const { entries, sdk, buckets: trialBuckets } = singleTrade ? singlePlan : fullPlan;
  const fixtureRows = singleTrade && projection ? 20 : (singleTrade ? 1 : 24) * 16 + 16;
  const rows = fixtureRows + sdk;
  const pages = resources.collections * (Math.ceil(rows / 100) + 1);
  // The fixed projection uses one transaction for all inserts and readbacks.
  const setup = { management: count * 5 + 4, fixture: fixtureRows * 2 + (singleTrade && projection ? 2 : 0) };
  const cleanup = { management: count * 5 + 4, pages, ownership: rows, deletion: rows, verify: rows };
  const sum = group => Object.values(group).reduce((total, n) => total + n, 0);
  const api = entries + sdk + sum(setup) + sum(cleanup);
  const buckets = trialBuckets + 3 + 4;
  const points = {
    execution: entries * limits.memoryGiB * limits.timeoutSeconds * 0.11108,
    invocation: entries * 13.3 / 10_000,
    postgres: buckets * 14.25,
    api: api * 100 / 10_000,
    storage: limits.storageBytes / 1e9 * 24 * 0.5,
    egress: 2 * 16 * 1024 ** 2 / 1e9 * 800,
    logs: 4 * 1024 ** 2 / 1e9 * (350 + 11.5 * limits.logDays),
  };
  return { resources, entries, sdk, fixtureRows, rows, setup, cleanup, api, buckets, points,
    estimate: Math.ceil(sum(points)), approvedCashYuan: limits.approvedCashYuan };
}

const singleTradeProjection = () => model(true, true);
module.exports = { createLedger, readLedger, reserve, finish, runSynthetic, singleTrade, model, singleTradeProjection,
  billingWindow, checkpoint };
if (require.main === module) console.log(JSON.stringify({ full: model(), singleTrade: model(true) }, null, 2));
