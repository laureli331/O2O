import { evaluateAccountQualification } from '../contracts/account-qualification';
import { isCnyFen, parseCnyFen } from '../contracts/money';
import { validateRepairApplicationNote } from '../contracts/request-application-command';
import type { RepairPublicCommand } from '../contracts/repair-public-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { matchesRepairApplicationRevision, repairApplicationRevisionId, type RepairApplicationVersionPorts } from './repair-application-version';
import { readCurrentRepairVersion } from './repair-request-version';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Update = Extract<RepairPublicCommand, { operation: 'application.update' | 'application.ackPolicy' }>;
type UpdatePorts<T> = Pick<RepairPublicGatewayPorts<T>, 'readDemand' | 'readRevision' | 'readRound' | 'sha256'
  | 'nowMilliseconds' | 'profile' | 'policy'> & AccountWriteControlStore<T> & {
  readonly applications: RepairApplicationVersionPorts<T>;
  readonly readQualification: (tx: T, id: string) => Promise<unknown>;
  readonly createPrivate: (tx: T, id: string, row: object) => Promise<void>;
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  readonly policyMatches: (value: unknown, account: string, policyId: string, now: number) => value is { revision: number };
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runs inside the public receipt transaction. The original acceptance belongs to this application, not to the editor's payload. */
export async function updateRepairApplication<T>(tx: T, account: string, command: Update, ports: UpdatePorts<T>):
  ReturnType<RepairPublicGatewayPorts<T>['updateApplication']> {
  const { objectId, expectedVersion } = command;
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
    || main.acceptedDemandRevisionId !== current.revision._id || main.acceptedTimeVersion !== current.revision.timeVersion
    || (command.operation === 'application.update' && (current.revision._id !== command.payload.revisionId
      || current.revision.timeVersion !== command.payload.timeVersion || current.revision.priceVersion !== command.payload.priceVersion))
    || (command.operation === 'application.ackPolicy' && command.payload.applicationRevisionId !== main.activeRevisionId)
    || !Number.isSafeInteger(now) || now < main.rankAt || Number(current.revision.startAt) <= now) return 'APPLICATION_STALE';

  const prior = await ports.applications.readRevision(tx, main.activeRevisionId);
  if (!matchesRepairApplicationRevision(main, prior, ports.sha256) || prior.action === 'withdraw'
    || prior.priceVersion !== current.revision.priceVersion || typeof prior.profileId !== 'string' || !prior.profileId
    || ((prior.action === 'submit' || prior.action === 'reapply') && prior.createdAt !== main.rankAt)) return 'APPLICATION_STALE';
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
  let evidence = acknowledged ? { acknowledgedPolicyId: prior.acknowledgedPolicyId, policyAcknowledgedBy: account,
    policyAcknowledgedAt: prior.policyAcknowledgedAt, ...(prior.policyRevision === undefined ? {} : { policyRevision: prior.policyRevision }) } : {};
  let terms;
  if (command.operation === 'application.ackPolicy') {
    const { policyId } = command.payload;
    const policy = await ports.policy(tx, account, policyId);
    if (!ports.policyMatches(policy, account, policyId, now)) return 'POLICY_CHANGED';
    if (prior.acknowledgedPolicyId === policyId && prior.policyRevision === policy.revision) return 'APPLICATION_LOCKED';
    const source = await ports.readPrivate(tx, main.activeRevisionId);
    if (!record(source) || source._id !== main.activeRevisionId || source.revisionId !== main.activeRevisionId
      || source.applicationId !== objectId || source.accountId !== account || source.version !== 1
      || (source.explanation !== null && typeof source.explanation !== 'string')
      || (source.estimatedServiceFeeFen !== null && !isCnyFen(source.estimatedServiceFeeFen))) return 'APPLICATION_STALE';
    const note = validateRepairApplicationNote(source.explanation ?? '');
    if (!note.ok) return 'APPLICATION_STALE';
    terms = { explanation: note.value || null, estimatedServiceFeeFen: source.estimatedServiceFeeFen };
    evidence = { acknowledgedPolicyId: policyId, policyRevision: policy.revision, policyAcknowledgedBy: account, policyAcknowledgedAt: now };
  } else {
    const input = command.payload.terms;
    const estimate = input.estimateYuan === undefined ? null : parseCnyFen(input.estimateYuan);
    const note = validateRepairApplicationNote(input.note);
    if (!note.ok || (estimate && !estimate.ok)) return 'APPLICATION_STALE';
    terms = { explanation: note.value || null, estimatedServiceFeeFen: estimate?.value ?? null };
  }
  const version = expectedVersion + 1;
  const applicationRevisionId = repairApplicationRevisionId(objectId, version, ports.sha256);
  await claimAccountWriteControl(tx, account, ports);
  await ports.applications.createRevision(tx, applicationRevisionId, {
    applicationId: objectId, revision: version, version: 1, rankAt: main.rankAt,
    ...(command.operation === 'application.ackPolicy'
      ? { action: 'ackPolicy', previousRevisionId: main.activeRevisionId, edited: prior.action === 'update' || prior.edited === true }
      : { action: 'update' }),
    demandRevisionId: current.revision._id, timeVersion: current.revision.timeVersion, priceVersion: current.revision.priceVersion,
    createdAt: now, updatedAt: now, profileId: prior.profileId,
    ...evidence,
  });
  await ports.createPrivate(tx, applicationRevisionId, {
    accountId: account, applicationId: objectId, revisionId: applicationRevisionId,
    ...terms,
    version: 1, createdAt: now, updatedAt: now,
  });
  await ports.applications.updateApplication(tx, objectId, { version, activeRevisionId: applicationRevisionId, updatedAt: now });
  return command.operation === 'application.ackPolicy'
    ? { version, policyId: command.payload.policyId, acknowledgedAt: now }
    : { version, applicationRevisionId, rankAt: main.rankAt };
}
