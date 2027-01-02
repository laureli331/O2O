type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const positiveInteger = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export function canApproveCaseCredit(access: unknown, actorId: string, commissionId: string, at: number, historical = false) {
  return row(access) && access.accountId === actorId && positiveInteger(at)
    && (access.state === 'active' || (historical && access.state === 'paused' && positiveInteger(access.revokedAt)))
    && Array.isArray(access.permissions) && access.permissions.includes('credit.approve')
    && Array.isArray(access.commissionIds) && access.commissionIds.includes(commissionId)
    && positiveInteger(access.grantedAt) && access.grantedAt <= at
    && (access.revokedAt == null || (positiveInteger(access.revokedAt) && access.revokedAt > at));
}

/** The caller has verified the original trade, locked commission and complete adjustment chain. */
export function verifyCaseCredit(account: string, proof: unknown, commission: Row, adjustments: readonly unknown[]) {
  if (!row(proof) || !row(proof.case) || !row(proof.action) || !row(proof.access) || proof.hasAdjustment !== false)
    throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
  const { case: c, action, access } = proof;
  const approvedAt = action.createdAt;
  if (!id(c._id) || c.kind !== 'investigation' || c.state !== 'closed' || !id(c.conclusion)
    || !row(c.target) || c.target.type !== 'commission' || c.target.id !== commission._id
    || !id(action._id) || action.caseId !== c._id || action.action !== 'credit.approved'
    || action.afterState !== 'closed' || !row(action.target) || action.target.type !== 'commission'
    || action.target.id !== commission._id || action.ownerId !== account || commission.debtorId !== account
    || !id(action.actorId) || !id(action.reason) || action.reason.length > 1000
    || !positiveInteger(approvedAt) || !positiveInteger(c.closedAt) || approvedAt < c.closedAt || approvedAt < Number(commission.formedAt)
    || !id(commission._id) || !canApproveCaseCredit(access, action.actorId, commission._id, approvedAt, true))
    throw Error('BILL_CASE_CREDIT_PROOF_REQUIRED');
  let ceiling = Number(commission.commissionFen);
  for (const adjustment of adjustments) {
    if (row(adjustment) && adjustment.commissionId === commission._id && Number(adjustment.approvedAt) <= approvedAt)
      ceiling = Number(adjustment.newFen);
  }
  if (!positiveInteger(action.amountFen) || !Number.isSafeInteger(ceiling) || action.amountFen > ceiling)
    throw Error('BILL_CASE_CREDIT_AMOUNT_INVALID');
  return { caseId: c._id, ownerId: account, approvedAt, amountFen: action.amountFen };
}
