'use strict';

const { phases, limits, calculate } = require('./fr00-98-repair-pg-budget.cjs');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Local synthetic ledger only. One trusted directory per trial, shared by all workers.
const trial = calculate();
const recoveryPhase = phases.length - 1;
const sdkLimit = kind => kind === 'mutation' ? limits.mutationSdk : limits.readSdk;
const digest = value => createHash('sha256').update(value).digest('hex');
const plan = digest(JSON.stringify({ phases, limits }));

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function createLedger(directory, startedAt) {
  check(Number.isSafeInteger(startedAt) && startedAt >= 0, 'invalid clock');
  const header = JSON.stringify({ plan, startedAt });
  fs.writeFileSync(path.join(directory, 'trial.jsonl'), header + '\n', { flag: 'wx', flush: true });
}

function readLedger(directory) {
  const lines = fs.readFileSync(path.join(directory, 'trial.jsonl'), 'utf8').split('\n');
  check(lines.pop() === '', 'incomplete ledger');
  const header = lines.shift();
  const { startedAt, plan: storedPlan } = JSON.parse(header);
  check(storedPlan === plan && Number.isSafeInteger(startedAt), 'invalid ledger');
  const state = { startedAt, lastAt: startedAt, hash: digest(header), entries: [], pending: [], frozen: false };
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
    }
  }
  return state;
}

function append(directory, at, transition) {
  const lock = path.join(directory, 'trial.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const state = readLedger(directory);
    check(Number.isSafeInteger(at) && at >= state.lastAt, 'clock reversed');
    const event = { at, ...transition(state) };
    const previous = state.hash;
    const hash = digest(previous + JSON.stringify(event));
    fs.appendFileSync(path.join(directory, 'trial.jsonl'), JSON.stringify({ previous, event, hash }) + '\n', { flush: true });
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

// A concurrent A/B pair is reserved as one event before either worker starts.
function reserve(directory, at, requests) {
  append(directory, at, state => {
    check(!state.pending.length, 'unresolved reservation');
    check(at + limits.timeoutSeconds * 1000 <= state.startedAt + limits.windowMinutes * 60_000, 'window exhausted');
    check(Array.isArray(requests) && requests.length >= 1 && requests.length <= 2, 'invalid batch');
    const phase = requests[0].phase;
    check(Number.isInteger(phase) && phases[phase], 'invalid phase');
    check(phase >= (state.entries.at(-1)?.phase ?? 0), 'phase reversed');
    check(!state.frozen || phase === recoveryPhase, 'unknown outcome');
    const entries = state.entries.slice();
    const batch = [];
    for (const { id, kind, phase: index } of requests) {
      check(index === phase && ['read', 'mutation'].includes(kind), 'invalid request');
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id), 'invalid id');
      check(!entries.some(item => item.id === id), 'duplicate id');
      const used = entries.filter(item => item.phase === phase && item.kind === kind).length;
      check(used < phases[phase][kind], 'phase exhausted');
      const entry = { phase, id, kind, sdk: sdkLimit(kind) };
      entries.push(entry);
      batch.push(entry);
    }
    check(entries.length <= trial.entries && entries.reduce((sum, entry) => sum + entry.sdk, 0) <= trial.sdk, 'trial exhausted');
    return { reserve: batch };
  });
}

function finish(directory, at, ids, unknown) {
  append(directory, at, state => {
    check(state.pending.length && Array.isArray(ids) && ids.length === state.pending.length &&
      state.pending.every((item, index) => item.id === ids[index]), 'pending mismatch');
    check(typeof unknown === 'boolean', 'missing outcome');
    return { ids, unknown };
  });
}

// Count attempts before dispatch. A started transaction owns its last slot until termination.
function countSdk(kind) {
  check(['read', 'mutation'].includes(kind), 'invalid path');
  let remaining = sdkLimit(kind);
  let active = false;
  return action => {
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
}

async function runSynthetic(directory, clock, requests, work) {
  reserve(directory, clock(), requests);
  const outcomes = await Promise.allSettled(requests.map(async request => work(request, countSdk(request.kind))));
  const unknown = outcomes.some(result => result.status === 'rejected' || result.value !== 'known');
  finish(directory, clock(), requests.map(request => request.id), unknown);
  return outcomes;
}

function model(singleTrade = false) {
  const resources = { collections: 28, indexes: 4, functions: 3 };
  const count = Object.values(resources).reduce((total, n) => total + n, 0);
  // A separate proposal for one confirmation path, with identity and recovery slots.
  const entries = singleTrade ? 10 : trial.entries;
  const sdk = singleTrade ? 4 * limits.mutationSdk + 6 * limits.readSdk : trial.sdk;
  const fixtureRows = (singleTrade ? 1 : 24) * 16 + 16;
  const rows = fixtureRows + sdk;
  const pages = resources.collections * (Math.ceil(rows / 100) + 1);
  const setup = { management: count * 5 + 4, fixture: fixtureRows * 2 };
  const cleanup = { management: count * 5 + 4, pages, ownership: rows, deletion: rows, verify: rows };
  const sum = group => Object.values(group).reduce((total, n) => total + n, 0);
  const api = entries + sdk + sum(setup) + sum(cleanup);
  const buckets = (singleTrade ? 2 : trial.buckets) + 3 + 4;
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

module.exports = { createLedger, readLedger, reserve, finish, runSynthetic, model };
if (require.main === module) console.log(JSON.stringify({ full: model(), singleTrade: model(true) }, null, 2));
