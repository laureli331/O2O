import { evaluateAccountQualification } from '../contracts/account-qualification';
import { parseCnyFen } from '../contracts/money';
import type { RepairPublicCommand } from '../contracts/repair-public-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { matchesRepairApplicationRevision, repairApplicationRevisionId, type RepairApplicationVersionPorts } from './repair-application-version';
import { readCurrentRepairVersion } from './repair-request-version';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Update = Extract<RepairPublicCommand, { operation: 'application.update' }>;
type UpdatePorts<T> = Pick<RepairPublicGatewayPorts<T>, 'readDemand' | 'readRevision' | 'readRound' | 'sha256'
  | 'nowMilliseconds' | 'profile'> & AccountWriteControlStore<T> & {
  readonly applications: RepairApplicationVersionPorts<T>;
  readonly readQualification: (tx: T, id: string) => Promise<unknown>;
  readonly createPrivate: (tx: T, id: string, row: object) => Promise<void>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runs inside the public receipt transaction. The original acceptance belongs to this application, not to the editor's payload. */
export async function updateRepairApplication<T>(tx: T, account: string, command: Update, ports: UpdatePorts<T>) {
  const { objectId, expectedVersion, payload } = command;
  const main = await ports.applications.readApplication(tx, objectId);
  if (!record(main) || main._id !== objectId || main.applicantAccountId !== account) return 'ACCESS_DENIED';
  if (main.status !== 'active' || main.version !== expectedVersion || expectedVersion >= Number.MAX_SAFE_INTEGER
    || typeof main.objectId !== 'string' || main.demandId !== main.objectId || typeof main.activeRevisionId !== 'string'
    || typeof main.rankAt !== 'number' || !Number.isSafeInteger(main.rankAt) || main.rankAt <= 0) return 'APPLICATION_LOCKED';
  const demand = await ports.readDemand(tx, main.objectId);
  const current = await readCurrentRepairVersion(tx, demand, ports);
  const now = ports.nowMilliseconds();
  if (!record(demand) || !current || demand._id !== main.objectId || demand.status !== 'open' || demand.ownerAccountId === account
    || demand.repairApplicationKeyVersion !== 1 || !Array.isArray(demand.applicationIds)
    || new Set(demand.applicationIds).size !== demand.applicationIds.length || !demand.applicationIds.includes(objectId)
    || demand.round !== main.round || current.round._id !== main.roundId || main.acceptedDemandVersion !== demand.version
    || main.acceptedDemandRevisionId !== payload.revisionId || current.revision._id !== payload.revisionId
    || current.revision.timeVersion !== payload.timeVersion || current.revision.priceVersion !== payload.priceVersion
    || !Number.isSafeInteger(now) || now < main.rankAt || Number(current.revision.startAt) <= now) return 'APPLICATION_STALE';

  const prior = await ports.applications.readRevision(tx, main.activeRevisionId);
  if (!matchesRepairApplicationRevision(main, prior, ports.sha256) || prior.action === 'withdraw'
    || prior.priceVersion !== payload.priceVersion || typeof prior.profileId !== 'string' || !prior.profileId
    || (prior.action !== 'update' && prior.createdAt !== main.rankAt)) return 'APPLICATION_STALE';
  const profile = await ports.profile(tx, account, prior.profileId);
  if (!record(profile) || profile._id !== prior.profileId || profile.accountId !== account || profile.kind !== 'repair'
    || profile.active !== true || !evaluateAccountQualification(account, await ports.readQualification(tx, account)).qualified) {
    return 'ACCESS_DENIED';
  }
  const acknowledged = prior.acknowledgedPolicyId !== undefined;
  if (acknowledged && (typeof prior.acknowledgedPolicyId !== 'string' || !prior.acknowledgedPolicyId
    || prior.policyAcknowledgedBy !== account || typeof prior.policyAcknowledgedAt !== 'number'
    || !Number.isSafeInteger(prior.policyAcknowledgedAt) || prior.policyAcknowledgedAt <= 0
    || prior.policyAcknowledgedAt > now)) return 'APPLICATION_STALE';
  const estimate = payload.terms.estimateYuan === undefined ? null : parseCnyFen(payload.terms.estimateYuan);
  if (estimate && !estimate.ok) return 'APPLICATION_STALE';
  const version = expectedVersion + 1;
  const applicationRevisionId = repairApplicationRevisionId(objectId, version, ports.sha256);
  await claimAccountWriteControl(tx, account, ports);
  await ports.applications.createRevision(tx, applicationRevisionId, {
    applicationId: objectId, revision: version, version: 1, action: 'update', rankAt: main.rankAt,
    demandRevisionId: payload.revisionId, timeVersion: payload.timeVersion, priceVersion: payload.priceVersion,
    createdAt: now, updatedAt: now, profileId: prior.profileId,
    ...(acknowledged ? { acknowledgedPolicyId: prior.acknowledgedPolicyId, policyAcknowledgedBy: account,
      policyAcknowledgedAt: prior.policyAcknowledgedAt } : {}),
  });
  await ports.createPrivate(tx, applicationRevisionId, {
    accountId: account, applicationId: objectId, revisionId: applicationRevisionId,
    explanation: payload.terms.note ?? null, estimatedServiceFeeFen: estimate?.value ?? null,
    version: 1, createdAt: now, updatedAt: now,
  });
  await ports.applications.updateApplication(tx, objectId, { version, activeRevisionId: applicationRevisionId, updatedAt: now });
  return { version, applicationRevisionId, rankAt: main.rankAt };
}
