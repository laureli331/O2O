import { evaluateAccountQualification } from '../contracts/account-qualification';
import { formatCnyFen, isCnyFen } from '../contracts/money';
import { validateRepairApplicationNote } from '../contracts/request-application-command';
import { CURRENT_COMMISSION_POLICY } from '../contracts/commission-policy';
import { matchesRepairApplicationRevision, repairApplicationId } from './repair-application-version';
import { policyMatches, type RepairPublicGatewayPorts } from './repair-public-gateway';
import { publicRepairRevision, readCurrentRepairVersion } from './repair-request-version';

export type DetailPorts<T> = Pick<RepairPublicGatewayPorts<T>, 'resolveAccount' | 'sha256' | 'readDemand' | 'readRevision'
  | 'readRound' | 'readApplication' | 'readApplicationRevision' | 'profile' | 'policy' | 'nowMilliseconds'> & {
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  readonly readQualification: (tx: T, account: string) => Promise<unknown>;
  readonly catalogLabels: (tx: T, communityId: string, categoryId: string) => Promise<unknown>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}

function version(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function beijing(epoch: number) {
  return new Date(epoch + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

export async function readRepairApplicationTerms<T>(tx: T, ports: Pick<DetailPorts<T>, 'readPrivate' | 'profile'>,
  applicationId: string, account: string, revisionId: string, profileId: string) {
  const profile = await ports.profile(tx, account, profileId);
  const details = await ports.readPrivate(tx, revisionId);
  if (!record(details) || details._id !== revisionId || details.accountId !== account || details.applicationId !== applicationId
    || details.revisionId !== revisionId || (details.explanation !== null && typeof details.explanation !== 'string')
    || (details.estimatedServiceFeeFen !== null && !isCnyFen(details.estimatedServiceFeeFen))) throw Error('INVALID_TERMS');
  const note = validateRepairApplicationNote(details.explanation ?? '');
  if (!note.ok) throw Error('INVALID_TERMS');
  return { profile, details: { explanation: note.value || null, estimatedServiceFeeFen: details.estimatedServiceFeeFen } };
}

async function readCandidate<T>(tx: T, ports: DetailPorts<T>, applicationId: string, demandId: string, roundId: string,
  revisionId: string, timeVersion: number, priceVersion: number, demandVersion: number, now: number, viewer: string | null) {
  const main = await ports.readApplication(tx, applicationId);
  if (!record(main) || main._id !== applicationId || main.objectId !== demandId || main.demandId !== demandId || main.roundId !== roundId
    || !id(main.applicantAccountId) || (viewer !== null && main.applicantAccountId !== viewer)
    || !id(main.activeRevisionId) || !version(main.version) || !version(main.rankAt)) throw Error('INVALID_APPLICATION');
  const revision = await ports.readApplicationRevision(tx, main.activeRevisionId);
  if (!matchesRepairApplicationRevision(main, revision, ports.sha256)) throw Error('INVALID_REVISION');
  if (main.status === 'withdrawn' && revision.action === 'withdraw') return null;
  if (main.status !== 'active' || revision.action === 'withdraw' || !id(revision.profileId)) throw Error('INVALID_APPLICATION');
  const account = main.applicantAccountId;
  const { profile, details } = await readRepairApplicationTerms(tx, ports, applicationId, account, main.activeRevisionId, revision.profileId);
  const policyId = revision.acknowledgedPolicyId;
  const policy = id(policyId) ? await ports.policy(tx, account, policyId) : null;
  const eligible = record(profile) && profile._id === revision.profileId && profile.accountId === account
    && profile.kind === 'repair' && profile.active === true && main.acceptedDemandVersion === demandVersion
    && revision.demandRevisionId === revisionId && revision.timeVersion === timeVersion && revision.priceVersion === priceVersion
    && revision.policyAcknowledgedBy === account && version(revision.policyAcknowledgedAt) && revision.policyAcknowledgedAt <= now
    && id(policyId) && policyMatches(policy, account, policyId, now) && revision.policyRevision === policy.revision
    && evaluateAccountQualification(account, await ports.readQualification(tx, account)).qualified;
  return {
    applicationId, applicationRevisionId: main.activeRevisionId, applicationVersion: main.version,
    rankAt: main.rankAt, appliedAt: beijing(main.rankAt), edited: revision.action === 'update' || revision.edited === true,
    name: record(profile) && id(profile.displayName) ? profile.displayName : '接单员',
    note: details.explanation ?? '', estimate: isCnyFen(details.estimatedServiceFeeFen) ? formatCnyFen(details.estimatedServiceFeeFen) : '',
    policyId: eligible ? policyId : undefined,
  };
}

export type RepairCandidate = NonNullable<Awaited<ReturnType<typeof readCandidate>>>;

/** The viewer is resolved inside the read transaction. A non-owner never enumerates the roster. */
export async function readRepairDetail<T>(tx: T, ports: DetailPorts<T>, demandId: string,
  action: 'detail' | 'candidates', profileId?: string, policyId?: string) {
  const account = await ports.resolveAccount(tx);
  if (!account || !id(demandId)) return null;
  const demand = await ports.readDemand(tx, demandId);
  if (!record(demand) || demand._id !== demandId || demand.status !== 'open' || !version(demand.version)
    || !id(demand.ownerAccountId) || !id(demand.currentRoundId) || !id(demand.activeRevisionId)) return null;
  const owner = demand.ownerAccountId === account;
  if (action === 'candidates' && !owner) return null;
  const current = await readCurrentRepairVersion(tx, demand, ports);
  if (!current || !version(current.round.version) || !version(current.revision.createdAt)) return null;
  const detail = publicRepairRevision(current.revision);
  if (!detail || detail.imageIds.length) return null;
  const labels = await ports.catalogLabels(tx, detail.communityId, detail.categoryId);
  if (!record(labels) || !id(labels.community) || !id(labels.category)) return null;
  const now = ports.nowMilliseconds();
  const roundId = demand.currentRoundId;
  const revisionId = demand.activeRevisionId;
  const ids: unknown = demand.applicationIds;
  if (!Array.isArray(ids) || !ids.every(id) || new Set(ids).size !== ids.length) return null;
  if (!version(now) || detail.dueAt <= now) return null;
  const ownId = repairApplicationId(roundId, account, ports.sha256);
  const selectedIds = action === 'candidates' ? ids : !owner && ids.includes(ownId) ? [ownId] : [];
  const candidates: RepairCandidate[] = [];
  for (const key of selectedIds) {
    const row = await readCandidate(tx, ports, key, demandId, roundId, revisionId, detail.timeVersion,
      detail.priceVersion, demand.version, now, owner ? null : account);
    if (row) candidates.push(row);
  }
  candidates.sort((a, b) => a.rankAt - b.rankAt || a.applicationId.localeCompare(b.applicationId));
  const profile = !owner && id(profileId) ? await ports.profile(tx, account, profileId) : null;
  const qualified = record(profile) && profile._id === profileId && profile.accountId === account
    && profile.kind === 'repair' && profile.active === true && evaluateAccountQualification(account, await ports.readQualification(tx, account)).qualified;
  const policy = qualified && id(policyId) && policyMatches(await ports.policy(tx, account, policyId), account, policyId, now);
  return {
    demandId, roundId, revisionId, roundVersion: current.round.version, demandVersion: demand.version,
    timeVersion: detail.timeVersion, priceVersion: detail.priceVersion, title: detail.title, description: detail.description,
    community: labels.community, category: labels.category, landmark: detail.landmark,
    publishedAt: beijing(current.revision.createdAt), start: beijing(detail.startAt), end: beijing(detail.dueAt),
    owner, candidates, profileId: qualified ? profileId : undefined, policyId: policy ? policyId : undefined,
    rate: CURRENT_COMMISSION_POLICY.terms.repair.rateBasisPoints / 100,
  };
}

export type RepairDetail = NonNullable<Awaited<ReturnType<typeof readRepairDetail>>>;
