'use strict';

const { billingWindow, checkpoint } = require('./fr00-99-repair-budget.cjs');

function controlledCapacity(control, verify, evidence, now, window, clock, cutoff, occupied = [], previous, sending) {
  const head = control.read(window);
  if (!head || head.stopped !== false || !Number.isSafeInteger(head.generation) || head.generation <= 0 ||
      JSON.stringify(billingWindow(head.window)) !== JSON.stringify(window) || !Array.isArray(head.occupiedStarts) ||
      !head.occupiedStarts.every(start => Number.isSafeInteger(start) && start >= 0 && start <= now &&
        (start - window.segmentOrigin) % 300_000 === 0)) {
    throw new Error('REPAIR_TRIAL_CONTROL');
  }
  try {
    const checkedAt = clock();
    const capacity = verify(evidence, now, window, checkedAt, cutoff, [...occupied, ...head.occupiedStarts]);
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

module.exports = { controlledCapacity };
