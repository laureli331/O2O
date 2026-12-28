'use strict';

const { phases, limits, calculate } = require('./fr00-98-repair-pg-budget.cjs');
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

function create(directory, startedAt, plan, tradeId) {
  check(Number.isSafeInteger(startedAt) && startedAt >= 0, 'invalid clock');
  if (plan === singlePlan) check(isIdentifier(tradeId), 'missing trial trade');
  const header = JSON.stringify({ plan: plan.digest, startedAt, tradeId });
  fs.writeFileSync(path.join(directory, 'trial.jsonl'), header + '\n', { flag: 'wx', flush: true });
}

function read(directory, plan) {
  const lines = fs.readFileSync(path.join(directory, 'trial.jsonl'), 'utf8').split('\n');
  check(lines.pop() === '', 'incomplete ledger');
  const header = lines.shift();
  const { startedAt, plan: storedPlan, tradeId } = JSON.parse(header);
  check(storedPlan === plan.digest && Number.isSafeInteger(startedAt), 'invalid ledger');
  const state = { startedAt, lastAt: startedAt, hash: digest(header), entries: [], pending: [], frozen: false };
  if (plan === singlePlan) {
    check(isIdentifier(tradeId), 'missing trial trade');
    state.tradeId = tradeId;
    state.unknownIds = [];
  }
  for (const line of lines) {
    const { event, previous, hash } = JSON.parse(line);
    check(previous === state.hash && hash === digest(previous + JSON.stringify(event)), 'invalid ledger');
    state.hash = hash;
    state.lastAt = event.at;
    if (event.reserve) {
      state.entries.push(...event.reserve);
      state.pending = event.reserve;
    } else {
      state.pending = [];
      state.frozen ||= event.unknown;
      if (plan === singlePlan) state.unknownIds.push(...event.unknownIds);
    }
  }
  return state;
}

function append(directory, time, plan, transition) {
  const lock = path.join(directory, 'trial.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const state = read(directory, plan);
    const at = typeof time === 'function' ? time() : time;
    check(Number.isSafeInteger(at) && at >= state.lastAt, 'clock reversed');
    const event = { at, ...transition(state, at) };
    const previous = state.hash;
    const hash = digest(previous + JSON.stringify(event));
    fs.appendFileSync(path.join(directory, 'trial.jsonl'), JSON.stringify({ previous, event, hash }) + '\n', { flush: true });
    return { at, startedAt: state.startedAt };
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
function reserveBatch(directory, time, requests, plan) {
  return append(directory, time, plan, (state, at) => {
    const { phases, limits } = plan;
    const recoveryPhase = phases.length - 1;
    check(!state.pending.length, 'unresolved reservation');
    check(at - state.startedAt <= limits.windowMinutes * 60_000 - limits.timeoutSeconds * 1000, 'window exhausted');
    check(Array.isArray(requests) && requests.length >= 1 && requests.length <= (plan === singlePlan ? 3 : 2), 'invalid batch');
    const phase = requests[0].phase;
    check(Number.isInteger(phase) && phases[phase], 'invalid phase');
    check(phase >= (state.entries.at(-1)?.phase ?? 0), 'phase reversed');
    check(!state.frozen || phase === recoveryPhase, 'unknown outcome');
    if (plan === singlePlan) checkSingleBatch(state.entries, requests);
    const entries = state.entries.slice();
    const batch = [];
    for (const { id, kind, phase: index, original, tradeId } of requests) {
      check(index === phase && ['read', 'mutation'].includes(kind), 'invalid request');
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id), 'invalid id');
      check(!entries.some(item => item.id === id), 'duplicate id');
      const used = entries.filter(item => item.phase === phase && item.kind === kind).length;
      check(used < phases[phase][kind], 'phase exhausted');
      const entry = { phase, id, kind, sdk: sdkLimit(kind) };
      if (requests.length === 3) entry.triple = true;
      if (plan === singlePlan) check(tradeId === state.tradeId, 'wrong trial trade');
      if (plan === singlePlan && phase === recoveryPhase) {
        const source = state.entries.find(item => item.id === original?.id && item.kind === 'mutation' &&
          state.unknownIds.includes(item.id));
        check(source && ['subject', 'operation', 'key'].every(field => source.original[field] === original[field]),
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
    check(entries.length <= plan.entries && entries.reduce((sum, entry) => sum + entry.sdk, 0) <= plan.sdk, 'trial exhausted');
    return { reserve: batch };
  });
}

function finishBatch(directory, time, ids, unknown, plan) {
  append(directory, time, plan, (state, at) => {
    check(state.pending.length && Array.isArray(ids) && ids.length === state.pending.length &&
      state.pending.every((item, index) => item.id === ids[index]), 'pending mismatch');
    if (plan === singlePlan) {
      const unknownIds = unknown(at);
      return { ids, unknown: unknownIds.length > 0, unknownIds };
    }
    check(typeof unknown === 'boolean', 'missing outcome');
    return { ids, unknown };
  });
}

// Count attempts before dispatch. A started transaction owns its last slot until termination.
function countSdk(kind) {
  check(['read', 'mutation'].includes(kind), 'invalid path');
  let remaining = sdkLimit(kind);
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
async function runSingleTrade(directory, clock, requests, work) {
  const batch = requests.map(({ id, phase, kind, tradeId, original }) => Object.freeze({
    id, phase, kind, tradeId, original: original && Object.freeze({ id: original.id, subject: original.subject,
      operation: original.operation, key: original.key }),
  }));
  const { at, startedAt } = reserveBatch(directory, clock, batch, singlePlan);
  const expiresAt = Math.min(startedAt + singleLimits.windowMinutes * 60_000, at + singleLimits.timeoutSeconds * 1000);
  let lastAt = at;
  let stopped = false;
  function checkTime(now) {
    check(Number.isSafeInteger(now) && now >= lastAt, 'clock reversed');
    lastAt = now;
    check(now < expiresAt, 'send window exhausted');
  }

  const outcomes = await Promise.allSettled(batch.map(async request => {
    const count = countSdk(request.kind);
    let closed = false;
    let uncertain = false;
    let inFlight;
    const send = async (action, transport) => {
      check(!closed, 'sender closed');
      try {
        check(!inFlight, 'send pending');
        check(typeof transport === 'function', 'missing synthetic transport');
        inFlight = Promise.resolve().then(async () => {
          checkTime(clock());
          check(!stopped || action === 'rollback', 'batch stopped');
          const remaining = count(action);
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
      const result = await work(request, send);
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

  let expired;
  finishBatch(directory, clock, batch.map(request => request.id), now => {
    check(now >= lastAt, 'clock reversed');
    expired = now >= expiresAt;
    return batch.filter((_, index) => expired || outcomes[index].status !== 'fulfilled' ||
      outcomes[index].value !== 'known').map(request => request.id);
  }, singlePlan);
  if (expired) return outcomes.map(result => result.status === 'fulfilled' ? { ...result, value: 'unknown' } : result);
  return outcomes;
}

const singleTrade = Object.freeze({
  createLedger: (directory, startedAt, tradeId) => create(directory, startedAt, singlePlan, tradeId),
  readLedger: directory => read(directory, singlePlan),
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
module.exports = { createLedger, readLedger, reserve, finish, runSynthetic, singleTrade, model, singleTradeProjection };
if (require.main === module) console.log(JSON.stringify({ full: model(), singleTrade: model(true) }, null, 2));
