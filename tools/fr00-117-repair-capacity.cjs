'use strict';

const { fits, projection } = require('./fr00-116-repair-budget.cjs');
const { limits } = require('./fr00-98-repair-pg-budget.cjs');
const { billingWindow } = require('./fr00-99-repair-budget.cjs');

const segmentMs = 300_000;
const maxSegments = projection().pgSegments;
const evidenceFields = ['identity', 'rowPermissions', 'sharedReservation', 'independentDigest',
  'billingWindows', 'pendingUsage', 'extraCosts'];
const timestamp = value => Number.isSafeInteger(value) && value >= 0;

// Local candidate only. An evidence reader must cover the target instance, including
// pending/background activity. Its forecast includes server termination and mandatory cleanup.
function capacityGuard(tradeId) {
  const occupied = new Set();
  let lastOrigin;
  let lastCutoff;
  return (evidence, now, bound, sentAt = now, minimumCutoff = 0, priorOccupied = [], reservedRequests = 0) => {
    if (!evidence || evidence.tradeId !== tradeId || !timestamp(now) ||
        !evidenceFields.every(field => typeof evidence.references?.[field] === 'string' &&
          evidence.references[field].trim().length > 0)) {
      throw new Error('REPAIR_TRIAL_CAPACITY_EVIDENCE');
    }
    const { cutoff, reconciledThrough, validUntil, segmentOrigin, occupiedStarts, businessThrough,
      cleanupFrom, cleanupThrough, additionalWindows, charges } = evidence;
    if (![cutoff, validUntil, segmentOrigin, businessThrough, cleanupFrom, cleanupThrough, sentAt].every(timestamp) ||
        cutoff < minimumCutoff || cutoff > now || reconciledThrough !== now || sentAt < now ||
        validUntil <= sentAt || segmentOrigin >= segmentMs ||
        businessThrough < sentAt + limits.timeoutSeconds * 1_000 ||
        cleanupFrom < businessThrough || cleanupThrough <= cleanupFrom ||
        !Array.isArray(occupiedStarts) || !occupiedStarts.every(start =>
          timestamp(start) && start <= now && (start - segmentOrigin) % segmentMs === 0) ||
        !Array.isArray(additionalWindows) || !additionalWindows.every(window =>
          window && timestamp(window.from) && timestamp(window.through) && window.through >= window.from) ||
        (lastOrigin !== undefined && segmentOrigin !== lastOrigin) ||
        (lastCutoff !== undefined && cutoff < lastCutoff) || !charges || typeof charges !== 'object') {
      throw new Error('REPAIR_TRIAL_CAPACITY_EVIDENCE');
    }
    const segment = time => Math.floor((time - segmentOrigin) / segmentMs);
    const forecast = [{ from: now, through: businessThrough }, { from: cleanupFrom, through: cleanupThrough }, ...additionalWindows];
    if (bound) {
      if (JSON.stringify(billingWindow(evidence.window)) !== JSON.stringify(bound) ||
          segmentOrigin !== bound.segmentOrigin || now < bound.from || !timestamp(evidence.tailThrough) ||
          evidence.tailThrough < cleanupThrough) throw new Error('REPAIR_TRIAL_BILLING_WINDOW');
      forecast.push({ from: cleanupThrough, through: evidence.tailThrough }, bound);
    }
    for (const start of priorOccupied) occupied.add(start);
    for (const start of occupiedStarts) occupied.add(start);
    if (occupied.size > maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
    const required = new Set([...occupied].map(segment));
    for (const { from, through } of forecast) {
      const first = segment(from);
      const last = segment(through);
      if (last - first >= maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
      // Count the terminal instant as well, including at a segment boundary.
      for (let index = first; index <= last; index++) required.add(index);
      if (required.size > maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
    }
    if (bound && (forecast.some(({ from, through }) => from < bound.from || through > bound.through) ||
        [...required].some(index => index < segment(bound.from) || index > segment(bound.through)))) {
      throw new Error('REPAIR_TRIAL_BILLING_WINDOW');
    }
    if (!Number.isSafeInteger(charges.requests) || charges.requests < 0 ||
        !Number.isSafeInteger(reservedRequests) || reservedRequests < 0 ||
        !fits({ extraPgSegments: 0, ...charges, requests: charges.requests + reservedRequests })) {
      throw new Error('REPAIR_TRIAL_EXTRA_COST');
    }
    lastOrigin = segmentOrigin;
    lastCutoff = cutoff;
    return { cutoff, occupiedStarts: [...occupied].sort((a, b) => a - b) };
  };
}

module.exports = { capacityGuard };
