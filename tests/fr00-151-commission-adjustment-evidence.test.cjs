'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { outputFiles: [bundle] } = buildSync({ entryPoints: ['packages/shared/src/application/commission-adjustment-evidence.ts'],
  bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = { exports: {} };
new Function('module', 'exports', bundle.text)(mod, mod.exports);
const { verifyCommissionAdjustments } = mod.exports;

test('FR00-151 approved correction chain recomputes locked cap and requires linked approval', () => {
  const c = { _id: 'commission', basisFen: 80000, rateBps: 500, capFen: 2000,
    commissionTerms: { rateBasisPoints: 500, capFen: 2000 }, commissionFen: 2000 };
  const a = { _id: 'a1', commissionId: c._id, seq: 1, caseId: 'case1', state: 'approved', approvedAt: 100,
    oldBasisFen: 80000, newBasisFen: 60000, oldFen: 2000, newFen: 2000, deltaFen: 0 };
  const b = { ...a, _id: 'a2', seq: 2, caseId: 'case2', approvedAt: 200,
    oldBasisFen: 60000, newBasisFen: 30000, newFen: 1500, deltaFen: -500 };
  const d = { ...b, _id: 'a3', seq: 3, caseId: 'case3', approvedAt: 300,
    oldBasisFen: 30000, newBasisFen: 50000, oldFen: 1500, newFen: 2000, deltaFen: 500 };
  const proofs = new Map([a,b,d].map(v => [v.caseId, {
    case: { _id: v.caseId, kind: 'correction', state: 'closed', target: { type: 'commission', id: c._id },
      closedAt: v.approvedAt, conclusion: 'approved' },
    action: { caseId: v.caseId, action: 'commission.approved', adjustmentId: v._id,
      oldBasisFen: v.oldBasisFen, newBasisFen: v.newBasisFen, afterState: 'closed', reason: 'verified',
      actorId: 'operator', createdAt: v.approvedAt },
    access: { accountId: 'operator', permissions: ['commission.adjust'], state: 'active', grantedAt: 1 },
  }]));
  assert.deepEqual(verifyCommissionAdjustments(c, [d,b,a], proofs), [a,b,d]);
  for (const patch of [{ deltaFen: -1000 }, { oldBasisFen: 80000 }, { seq: 1 }, { commissionId: 'other' },
    { newFen: 1000 }, { caseId: 'case1' }])
    assert.throws(() => verifyCommissionAdjustments(c, [a,{ ...b, ...patch },d], proofs), /BILL_ADJUSTMENT/);
  assert.throws(() => verifyCommissionAdjustments(c, [a,b,d], new Map()), /BILL_ADJUSTMENT/);
  const bad = new Map(proofs);
  bad.set('case2', { ...proofs.get('case2'), access: { accountId: 'other', permissions: ['commission.adjust'], state: 'active', grantedAt: 1 } });
  assert.throws(() => verifyCommissionAdjustments(c, [a,b,d], bad), /BILL_ADJUSTMENT_PROOF_REQUIRED/);
});
