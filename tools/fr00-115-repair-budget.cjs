'use strict';

const { model, singleTradeProjection } = require('./fr00-99-repair-budget.cjs');
const { projection } = require('./fr00-114-repair-budget.cjs');

// Only for the fixed synthetic path. The original launcher and FR00-114 stop remain in force.
const insertLimits = Object.freeze({ confirmation: 4, commission: 1 });
const sum = group => Object.values(group).reduce((total, value) => total + value, 0);

function capacity(batches = 10, review = true) {
  if (![8, 10].includes(batches) || typeof review !== 'boolean') throw new Error('unknown scenario');
  const base = singleTradeProjection();
  const { counts, extra } = projection(batches, review);
  const rows = base.fixtureRows + sum(insertLimits);
  const pages = base.resources.collections * (Math.ceil(rows / 100) + 1);
  // Two separate control stores. Reserve one resource and one full management allowance per store per phase.
  const controls = 2 * (5 + 4);
  const setup = { ...base.setup, controls, create: counts.create };
  const cleanup = { ...base.cleanup, pages, ownership: rows, deletion: rows, verify: rows,
    controls, gate: counts.cleanupRead + counts.cleanupEvidence };
  const business = base.entries + base.sdk + extra - setup.create - cleanup.gate;
  const api = sum(setup) + business + sum(cleanup);
  const points = sum(base.points) + (api - base.api) / 100;
  return { rows, setup, cleanup, business, api, points, estimate: Math.ceil(points), counts };
}

// All additions must have verified upper bounds. This is arithmetic only, never a launch permit.
function fits({ requests, otherPoints, extraPgSegments, cash, retries }) {
  const maximum = capacity();
  const limit = model(true);
  return [requests, extraPgSegments].every(n => Number.isSafeInteger(n) && n >= 0) &&
    Number.isFinite(otherPoints) && otherPoints >= 0 && cash === 0 && retries === 0 &&
    maximum.api + requests <= limit.api &&
    maximum.points + requests / 100 + otherPoints + extraPgSegments * 14.25 <= limit.estimate;
}

module.exports = { insertLimits, capacity, fits };
if (require.main === module) console.log(JSON.stringify([capacity(8, false), capacity(10, false), capacity()], null, 2));
