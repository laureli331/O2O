'use strict';

const { billingWindow, checkpoint } = require('./fr00-99-repair-budget.cjs');

// A, B and R each retain a denied ledger/authority read pair and one attempted stop.
const stopAllowance = 3 * (2 + 1);

function controlledCapacity(control, verify, authority, now, window, clock, cutoff, occupied = [], previous, sending) {
  const { head, evidence } = authority;
  if (!head || head.stopped !== false || !Number.isSafeInteger(head.generation) || head.generation <= 0 ||
      JSON.stringify(billingWindow(head.window)) !== JSON.stringify(window) || !Array.isArray(head.occupiedStarts) ||
      !head.occupiedStarts.every(start => Number.isSafeInteger(start) && start >= 0 && start <= now &&
        (start - window.segmentOrigin) % 300_000 === 0)) {
    throw new Error('REPAIR_TRIAL_CONTROL');
  }
  try {
    const checkedAt = clock();
    const capacity = verify(evidence, now, window, checkedAt, cutoff, [...occupied, ...head.occupiedStarts],
      Math.max(control.allowance ?? stopAllowance, stopAllowance));
    const snapshot = checkpoint(head.snapshot, previous, capacity.cutoff);
    if (snapshot.generation !== head.generation) throw new Error('REPAIR_TRIAL_SNAPSHOT');
    if (sending && snapshot.version !== previous.version) throw new Error('REPAIR_TRIAL_SNAPSHOT');
    if (JSON.stringify(snapshot) !== JSON.stringify(checkpoint(evidence.snapshot, previous, capacity.cutoff))) {
      throw new Error('REPAIR_TRIAL_SNAPSHOT');
    }
    return { ...capacity, snapshot, checkedAt };
  } catch (error) {
    if ((sending || ['REPAIR_TRIAL_PG_SEGMENTS', 'REPAIR_TRIAL_BALANCE', 'REPAIR_TRIAL_EXTRA_COST'].includes(error.message)) &&
        control.stop(window, head.generation) !== true) throw new Error('REPAIR_TRIAL_CONTROL');
    throw error;
  }
}

module.exports = { controlledCapacity, stopAllowance };
