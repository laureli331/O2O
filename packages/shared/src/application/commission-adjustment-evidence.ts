import { calculateCommissionFen, type CommissionTerms } from '../contracts/commission-policy';
import { isCnyFen } from '../contracts/money';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Validate an authoritative, complete chain against the original locked terms.
 * Approval proof is read separately from trusted storage, never from a client command.
 */
export function verifyCommissionAdjustments(commission: unknown, adjustments: readonly unknown[],
  proofs: ReadonlyMap<string, unknown>) {
  if (!row(commission) || !id(commission._id) || !isCnyFen(commission.basisFen)
    || !nat(commission.rateBps) || commission.rateBps > 10000
    || !(commission.capFen === null || nat(commission.capFen)) || !nat(commission.commissionFen))
    throw Error('BILL_ADJUSTMENT_INVALID');
  const terms: CommissionTerms = { rateBasisPoints: commission.rateBps, capFen: commission.capFen };
  if (!row(commission.commissionTerms) || commission.commissionTerms.rateBasisPoints !== terms.rateBasisPoints
    || commission.commissionTerms.capFen !== terms.capFen
    || calculateCommissionFen(commission.basisFen, terms) !== commission.commissionFen)
    throw Error('BILL_ADJUSTMENT_INVALID');
  const approved = adjustments.filter(a => row(a) && a.state === 'approved');
  if (adjustments.some(a => !row(a) || !['approved', 'pending', 'rejected'].includes(String(a.state))))
    throw Error('BILL_ADJUSTMENT_INVALID');
  if (!approved.every((a): a is Row => row(a) && nat(a.seq) && a.seq > 0)) throw Error('BILL_ADJUSTMENT_INVALID');
  approved.sort((a, b) => Number(a.seq) - Number(b.seq));
  let basis = commission.basisFen, amount = commission.commissionFen;
  const seen = new Set<string>(), cases = new Set<string>();
  for (const [index, a] of approved.entries()) {
    const proof = typeof a.caseId === 'string' ? proofs.get(a.caseId) : undefined;
    if (!id(a._id) || seen.has(a._id) || a.commissionId !== commission._id || a.seq !== index + 1
      || !id(a.caseId) || cases.has(a.caseId) || !nat(a.approvedAt) || !nat(a.oldBasisFen)
      || !isCnyFen(a.newBasisFen) || a.oldBasisFen !== basis || a.oldFen !== amount
      || !nat(a.newFen) || calculateCommissionFen(a.newBasisFen, terms) !== a.newFen
      || a.deltaFen !== a.newFen - amount || !row(proof) || !row(proof.case) || !row(proof.action)
      || !row(proof.access)) throw Error('BILL_ADJUSTMENT_INVALID');
    const c = proof.case, action = proof.action, access = proof.access;
    if (c._id !== a.caseId || c.kind !== 'correction' || c.state !== 'closed'
      || !row(c.target) || c.target.type !== 'commission' || c.target.id !== commission._id
      || !nat(c.closedAt) || c.closedAt !== a.approvedAt || !id(c.conclusion)
      || action.caseId !== c._id || action.action !== 'commission.approved'
      || action.adjustmentId !== a._id || action.oldBasisFen !== a.oldBasisFen || action.newBasisFen !== a.newBasisFen
      || action.afterState !== 'closed' || !id(action.reason) || !id(action.actorId)
      || action.createdAt !== a.approvedAt || access.accountId !== action.actorId
      || !Array.isArray(access.permissions) || !access.permissions.includes('commission.adjust')
      || access.state !== 'active' || !nat(access.grantedAt) || access.grantedAt > a.approvedAt
      || (access.revokedAt != null && (!nat(access.revokedAt) || access.revokedAt <= a.approvedAt)))
      throw Error('BILL_ADJUSTMENT_PROOF_REQUIRED');
    seen.add(a._id); cases.add(a.caseId); basis = a.newBasisFen; amount = a.newFen;
  }
  return approved;
}
