'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { outputFiles: [bundle] } = buildSync({ entryPoints: ['packages/shared/src/application/bill-credit-allocation.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = { exports: {} };
new Function('module', 'exports', bundle.text)(mod, mod.exports);
const { planCreditAllocations } = mod.exports;
test('FR00-151 credits use earliest eligible due, retain remainder and reject foreign accounts', () => {
  const credits = [{ _id: 'c1', ownerId: 'a', amountFen: 100, usedFen: 10, approvedAt: 1, state: 'approved' },
    { _id: 'c2', ownerId: 'a', amountFen: 30, usedFen: 0, approvedAt: 2, state: 'approved' }];
  const due = (id, at, amount, state = 'pending') => ({ _id: id, debtorId: 'a', dueAt: at,
    originalFen: amount, appliedFen: 0, creditFen: 0, state });
  const dues = [due('later', 5, 50), due('paused', 1, 100, 'paused'), due('earlier', 2, 80)];
  assert.deepEqual(planCreditAllocations('a', credits, dues), [
    { creditId: 'c1', dueId: 'earlier', amountFen: 80 },
    { creditId: 'c1', dueId: 'later', amountFen: 10 },
    { creditId: 'c2', dueId: 'later', amountFen: 30 },
  ]);
  assert.deepEqual(planCreditAllocations('a', credits, [due('small', 1, 5)]),
    [{ creditId: 'c1', dueId: 'small', amountFen: 5 }]);
  assert.throws(() => planCreditAllocations('b', credits, dues), /BILL_CREDIT_INVALID/);
  assert.throws(() => planCreditAllocations('a', credits, [{ ...dues[0], debtorId: 'b' }]), /BILL_DUE_INVALID/);
  assert.throws(() => planCreditAllocations('a', [{ ...credits[0], usedFen: 101 }], dues), /BILL_CREDIT_INVALID/);
});
