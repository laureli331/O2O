const assert = require('node:assert/strict');
const test = require('node:test');

const initial = Object.freeze({
  approval: 'unissued', occupancy: 'empty', ledgerHead: 'head-0', anchorHead: 'head-0',
});
const reserved = Object.freeze({
  approval: 'issued', occupancy: 'held', ledgerHead: 'head-1', anchorHead: 'head-1',
});

test('FR00-127 one-sided restoration leaves a surviving stop indicator', () => {
  const oldLedger = { ...reserved, ledgerHead: initial.ledgerHead };
  const oldAnchor = { ...reserved, anchorHead: initial.anchorHead };
  const oldApproval = { ...reserved, approval: initial.approval };
  const oldOccupancy = { ...reserved, occupancy: initial.occupancy };

  assert.notEqual(oldLedger.ledgerHead, oldLedger.anchorHead);
  assert.notEqual(oldAnchor.ledgerHead, oldAnchor.anchorHead);
  assert.equal(oldApproval.occupancy, 'held');
  assert.equal(oldApproval.ledgerHead, reserved.ledgerHead);
  assert.equal(oldOccupancy.approval, 'issued');
  assert.equal(oldOccupancy.ledgerHead, reserved.ledgerHead);
});

test('FR00-127 common restoration makes two histories locally indistinguishable', () => {
  const historyWithoutReservation = [initial];
  const historyWithReservationAndRestore = [initial, reserved, { ...initial }];
  const unreservedView = historyWithoutReservation.at(-1);
  const restoredView = historyWithReservationAndRestore.at(-1);

  assert.notDeepEqual(historyWithReservationAndRestore[1], unreservedView);
  assert.deepEqual(restoredView, unreservedView);
  assert.equal(restoredView.ledgerHead, restoredView.anchorHead);
});

// Models evidence review after a restore. It has no launch or transport interface.
function reviewRestoredSnapshot(local, independent) {
  if (independent?.batch !== 'synthetic-batch' || independent.current !== true) {
    return 'freeze: independent evidence unverified';
  }
  if (independent.approval !== local.approval || independent.head !== local.ledgerHead ||
      local.ledgerHead !== local.anchorHead) {
    return 'freeze: conflicting evidence';
  }
  if (independent.approval === 'issued') {
    return 'freeze: prior issuance confirmed';
  }
  return 'freeze: manual review required';
}

test('FR00-127 absent, stale or conflicting independent evidence freezes a restored batch', () => {
  const matching = { batch: 'synthetic-batch', current: true, approval: 'unissued', head: 'head-0' };

  for (const unverified of [undefined, { ...matching, current: false }, { ...matching, batch: 'other' }]) {
    assert.equal(reviewRestoredSnapshot(initial, unverified), 'freeze: independent evidence unverified');
  }
  for (const conflicting of [{ ...matching, approval: 'issued' }, { ...matching, head: 'head-1' }]) {
    assert.equal(reviewRestoredSnapshot(initial, conflicting), 'freeze: conflicting evidence');
  }
  assert.equal(reviewRestoredSnapshot(initial, matching), 'freeze: manual review required');
  assert.equal(reviewRestoredSnapshot(reserved, { ...matching, approval: 'issued', head: 'head-1' }),
    'freeze: prior issuance confirmed');
});
