import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';

/** Candidate keys are scoped to a trusted account and a specific service round. */
export function errandRoundId(demandId: string, round: number, sha256: IdempotencySha256Utf8Hex) {
  if (!Number.isSafeInteger(round) || round < 1) throw new Error('ERRAND_INVALID_ROUND');
  return derive(['o2o.errand.round.v1', demandId, round], 'errand_round_v1_', sha256);
}

export function repairApplicationId(roundId: string, accountId: string, sha256: IdempotencySha256Utf8Hex) {
  return derive(['o2o.repair.application.v1', roundId, accountId], 'repair_app_v1_', sha256);
}

export function errandApplicationId(roundId: string, accountId: string, sha256: IdempotencySha256Utf8Hex) {
  return derive(['o2o.errand.application.v1', roundId, accountId], 'errand_app_v1_', sha256);
}

export function repairApplicationRevisionId(applicationId: string, revision: number, sha256: IdempotencySha256Utf8Hex) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('REPAIR_INVALID_APPLICATION_REVISION');
  return applicationId.startsWith('errand_app_v1_')
    ? derive(['o2o.errand.application-revision.v1', applicationId, revision], 'errand_app_rev_v1_', sha256)
    : derive(['o2o.repair.application-revision.v1', applicationId, revision], 'repair_app_rev_v1_', sha256);
}

function derive(parts: readonly (string | number)[], prefix: string, sha256: IdempotencySha256Utf8Hex) {
  if (parts.some((part) => typeof part === 'string' && (!part || part.trim() !== part))) throw new Error('REPAIR_INVALID_APPLICATION_KEY');
  const hash = sha256(JSON.stringify(parts));
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('REPAIR_INVALID_APPLICATION_KEY');
  return prefix + hash;
}

export interface RepairApplicationVersionPorts<T> {
  readonly readApplication: (tx: T, id: string) => Promise<unknown>;
  readonly readRevision: (tx: T, id: string) => Promise<unknown>;
  readonly createRevision: (tx: T, id: string, row: object) => Promise<void>;
  readonly updateApplication: (tx: T, id: string, row: object) => Promise<void>;
}

export function matchesRepairApplicationRevision(main: Record<string, unknown>, revision: unknown,
  sha256: IdempotencySha256Utf8Hex): revision is Record<string, unknown> {
  if (!record(revision) || !identifier(main._id) || !identifier(main.activeRevisionId) || !identifier(main.roundId)
    || !identifier(main.applicantAccountId) || !positive(main.version) || !positive(revision.revision)) return false;
  const expectedId = main._id.startsWith('errand_app_v1_')
    ? errandApplicationId(main.roundId, main.applicantAccountId, sha256)
    : repairApplicationId(main.roundId, main.applicantAccountId, sha256);
  return main._id === expectedId
    && main.activeRevisionId === repairApplicationRevisionId(main._id, revision.revision, sha256)
    && revision._id === main.activeRevisionId && revision.applicationId === main._id
    && revision.demandRevisionId === main.acceptedDemandRevisionId
    && revision.timeVersion === main.acceptedTimeVersion && positive(revision.priceVersion)
    && main.version === revision.revision
    && ((revision.action === 'submit' && revision.revision === 1)
      || (revision.action === 'withdraw' && revision.revision > 1)
      || ((revision.action === 'update' || revision.action === 'ackPolicy') && revision.revision > 1 && positive(revision.rankAt)
        && revision.rankAt === main.rankAt && positive(revision.createdAt) && revision.createdAt >= revision.rankAt)
      || (revision.action === 'reapply' && revision.revision >= 3))
    && (revision.action !== 'ackPolicy' || (revision.previousRevisionId === repairApplicationRevisionId(main._id, revision.revision - 1, sha256)
      && identifier(revision.acknowledgedPolicyId) && positive(revision.policyRevision)
      && revision.policyAcknowledgedBy === main.applicantAccountId && revision.policyAcknowledgedAt === revision.createdAt));
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function identifier(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
