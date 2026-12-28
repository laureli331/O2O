'use strict';

const { model } = require('./fr00-99-repair-budget.cjs');
const { capacity } = require('./fr00-115-repair-budget.cjs');
const { sdk } = require('./fr00-116-repair-limits.cjs');

// Ten batches plus one offline review. All SDK attempts retain their two pre-send reads.
function projection() {
  const prior = capacity();
  const saved = (model(true).sdk - sdk) * 3;
  const api = prior.api - saved;
  const points = prior.points - saved / 100 + 14.25;
  const sum = group => Object.values(group).reduce((total, n) => total + n, 0);
  return { sdk, beforeSend: sdk * 2, setup: sum(prior.setup), business: prior.business - saved, cleanup: sum(prior.cleanup),
    api, pgSegments: 10, points, estimate: Math.ceil(points) };
}

// Extra requests use the 100/10k API rate. Mini-program calls pay the rate difference separately.
function fits({ requests, miniProgramCalls, otherPoints, extraPgSegments, cash, retries }) {
  const current = projection();
  const limit = model(true);
  return [requests, miniProgramCalls, extraPgSegments].every(n => Number.isSafeInteger(n) && n >= 0) &&
    Number.isFinite(otherPoints) && otherPoints >= 0 && cash === 0 && retries === 0 &&
    current.api + requests <= limit.api && miniProgramCalls <= current.api + requests &&
    current.points + (requests + miniProgramCalls) / 100 + otherPoints + extraPgSegments * 14.25 <= limit.estimate;
}

module.exports = { projection, fits };
if (require.main === module) console.log(projection());
