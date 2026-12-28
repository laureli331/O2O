'use strict';

const { model, singleTradeProjection } = require('./fr00-99-repair-budget.cjs');

// Conditional operation counts, not an authorization or a provider billing guarantee.
function projection(batches = 8, incident = false) {
  const base = singleTradeProjection();
  const limit = model(true);
  const counts = {
    create: 2,
    reserveAndFinish: batches * 2 * 4,
    beforeEntry: base.entries * 2,
    beforeSend: base.sdk * 2,
    identity: base.entries,
    platformEvidence: base.entries,
    cleanupRead: 2,
    cleanupEvidence: 4,
  };
  // One separately reviewed pending triple, no retry or new invocation.
  if (incident) Object.assign(counts, { reviewRead: 2, reviewEvidence: 4, reviewWrite: 2 });
  const extra = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const api = base.api + extra;
  const points = Object.values(base.points).reduce((sum, n) => sum + n, 0) + extra / 100;
  const estimate = Math.ceil(points);
  const blocked = api > limit.api || estimate > limit.estimate;
  return { batches, counts, extra, api, points, estimate, blocked };
}

function requireCapacity() {
  // The local launcher also accepts individual requests, so reserve the worst case.
  const capacity = projection(10);
  if (capacity.blocked) throw new Error('FR00-114 exceeds the original request and point limits');
}

module.exports = { projection, requireCapacity };
if (require.main === module) console.log(JSON.stringify([projection(), projection(10), projection(10, true)], null, 2));
