'use strict';

const fs = require('node:fs');
const { join } = require('node:path');
const { stopAllowance } = require('./fr00-121-repair-control.cjs');
const { model } = require('./fr00-99-repair-budget.cjs');

// One startup claim, twenty advance comparisons and up to three stop comparisons.
// The earlier nine-request allowance remains intact even with a single owner.
const batches = model(true).entries;
const allowance = stopAllowance + 1 + batches * 2 + 3;

// Local synthetic supervisor only. The directory is provisioned once per batch,
// separately from both stores. Never pass the launch capability to a worker.
function supervisor(directory, authorization) {
  let launched = false;
  return function launch(ledger) {
    if (launched) throw new Error('REPAIR_TRIAL_ENTRY');
    launched = true;
    // No release or takeover, including after a partial write or lost acknowledgement.
    fs.writeFileSync(join(directory, 'occupied'), 'single owner; stop attempt reserved', { flag: 'wx', flush: true });
    let closed = false;
    let active = false;
    let stopAttempted = false;
    let remaining = batches;
    const { directory: ledgerDirectory, anchor, control } = ledger;
    const entry = Object.freeze({
      allowance: authorization?.allowance ?? allowance,
      acceptsTrade(tradeId, digest) {
        return !authorization || (authorization.tradeId === tradeId && authorization.digest === digest);
      },
      accepts(directory, store, stop) {
        return directory === ledgerDirectory && store === guardedAnchor && stop === guardedControl;
      },
      close() { closed = true; },
      async run(work) {
        if (closed || active || !remaining) throw new Error('REPAIR_TRIAL_ENTRY');
        remaining--;
        active = true;
        try {
          const outcomes = await work();
          if (outcomes.some(item => item.status === 'rejected')) closed = true;
          return outcomes;
        } catch (error) {
          closed = true;
          throw error;
        } finally {
          active = false;
        }
      },
    });
    const assertActive = () => {
      if (!active || closed) throw new Error('REPAIR_TRIAL_ENTRY');
    };
    const guardedAnchor = Object.freeze({
      entry,
      assertActive,
      assertBinding(window, tradeId, digest) {
        if (authorization && (!entry.acceptsTrade(tradeId, digest) ||
            JSON.stringify(window) !== JSON.stringify(authorization.window))) {
          closed = true;
          throw new Error('REPAIR_TRIAL_ENTRY');
        }
      },
      read(window) {
        assertActive();
        return anchor.read(window);
      },
      advance(previous, hash) {
        assertActive();
        return anchor.advance(previous, hash);
      },
    });
    const guardedControl = Object.freeze({
      stop(window, generation) {
        if (!active || !closed || stopAttempted) throw new Error('REPAIR_TRIAL_ENTRY');
        stopAttempted = true;
        return control.stop(window, generation);
      },
    });
    return Object.freeze({ ...ledger, anchor: guardedAnchor, control: guardedControl, entry });
  };
}

module.exports = { supervisor, allowance };
