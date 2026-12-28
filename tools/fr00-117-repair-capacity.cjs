'use strict';

const { fits, projection } = require('./fr00-116-repair-budget.cjs');
const { limits } = require('./fr00-98-repair-pg-budget.cjs');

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
  return (evidence, now) => {
    if (!evidence || evidence.tradeId !== tradeId || !timestamp(now) ||
        !evidenceFields.every(field => typeof evidence.references?.[field] === 'string' &&
          evidence.references[field].trim().length > 0)) {
      throw new Error('REPAIR_TRIAL_CAPACITY_EVIDENCE');
    }
    const { cutoff, reconciledThrough, validUntil, segmentOrigin, occupiedStarts, businessThrough,
      cleanupFrom, cleanupThrough, additionalWindows, charges } = evidence;
    if (![cutoff, validUntil, segmentOrigin, businessThrough, cleanupFrom, cleanupThrough].every(timestamp) ||
        cutoff > now || reconciledThrough !== now || validUntil <= now || segmentOrigin >= segmentMs ||
        businessThrough < now + limits.timeoutSeconds * 1_000 ||
        cleanupFrom < businessThrough || cleanupThrough <= cleanupFrom ||
        !Array.isArray(occupiedStarts) || !occupiedStarts.every(start =>
          timestamp(start) && start <= now && (start - segmentOrigin) % segmentMs === 0) ||
        !Array.isArray(additionalWindows) || !additionalWindows.every(window =>
          window && timestamp(window.from) && timestamp(window.through) && window.through >= window.from) ||
        (lastOrigin !== undefined && segmentOrigin !== lastOrigin) ||
        (lastCutoff !== undefined && cutoff < lastCutoff) || !charges || typeof charges !== 'object') {
      throw new Error('REPAIR_TRIAL_CAPACITY_EVIDENCE');
    }
    lastOrigin = segmentOrigin;
    lastCutoff = cutoff;
    const segment = time => Math.floor((time - segmentOrigin) / segmentMs);
    for (const start of occupiedStarts) occupied.add(start);
    if (occupied.size > maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
    const required = new Set([...occupied].map(segment));
    for (const { from, through } of [{ from: now, through: businessThrough },
      { from: cleanupFrom, through: cleanupThrough }, ...additionalWindows]) {
      const first = segment(from);
      const last = segment(through);
      if (last - first >= maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
      // Count the terminal instant as well, including at a segment boundary.
      for (let index = first; index <= last; index++) required.add(index);
      if (required.size > maxSegments) throw new Error('REPAIR_TRIAL_PG_SEGMENTS');
    }
    if (!fits({ ...charges, extraPgSegments: 0 })) throw new Error('REPAIR_TRIAL_EXTRA_COST');
  };
}

module.exports = { capacityGuard };
