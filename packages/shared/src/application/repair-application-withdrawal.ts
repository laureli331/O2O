import { parseCommandEnvelope, type CommandEnvelope } from '../contracts/command';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts, type VerifiedWechatIdentity } from './resolve-account-identity';
import { matchesRepairApplicationRevision, repairApplicationRevisionId, type RepairApplicationVersionPorts } from './repair-application-version';
import { readCurrentRepairVersion, type RepairVersionPorts } from './repair-request-version';

export type RepairWithdrawalCommand = CommandEnvelope<{ readonly roundId: string }, 'application.withdraw'>;
export function parseRepairWithdrawalCommand(input: unknown): RepairWithdrawalCommand | null {
  try {
    const parsed = parseCommandEnvelope(input);
    if (!parsed.ok || parsed.value.operation !== 'application.withdraw' || !positive(parsed.value.expectedVersion)) return null;
    const payload = parsed.value.payload;
    if (!record(payload) || Object.keys(payload).length !== 1 || !Object.hasOwn(payload, 'roundId')) return null;
    const roundId = payload.roundId;
    return identifier(roundId) ? { ...parsed.value, operation: 'application.withdraw', payload: { roundId } } : null;
  } catch { return null; }
}

type IdentityPorts = Pick<ResolveAccountIdentityPorts, 'expectedWechatAppId' | 'readVerifiedWechatIdentity'>;
export interface RepairWithdrawalPorts<T> extends IdentityPorts, AccountWriteControlStore<T> {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  readonly nowMilliseconds: () => number;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly findBindings: (tx: T, identity: VerifiedWechatIdentity) => Promise<unknown>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly readDemand: (tx: T, id: string) => Promise<unknown>;
  readonly versions: Pick<RepairVersionPorts<T>, 'readRevision' | 'readRound'>;
  readonly applications: RepairApplicationVersionPorts<T>;
  readonly notifyPublisher: (tx: T, row: { applicationId: string; applicationRevisionId: string; roundId: string;
    objectId: string; recipientId: string; createdAtMs: number; sourceVersion: number; requestId: string }) => Promise<void>;
}

export async function withdrawRepairApplication<T>(input: unknown, ports: RepairWithdrawalPorts<T>) {
  const command = parseRepairWithdrawalCommand(input);
  if (!command) return { kind: 'invalid-command' } as const;
  let started = false;
  return ports.runAtomic(async (tx) => {
    if (started) throw new Error('WITHDRAW_TRANSACTION_REENTERED');
    started = true;
    const account = await resolveAccountIdentity({ ...ports, findWechatAccountBindings: (identity) => ports.findBindings(tx, identity) });
    if (account.kind !== 'resolved') return { kind: 'forbidden' } as const;
    const { claimId, digest } = withdrawalIdentity(account.accountId, command, ports.sha256Utf8Hex);
    const prior = await ports.readReceipt(tx, claimId);
    if (prior !== null) return withdrawalReceipt(prior, claimId, account.accountId, command, digest);
    const main = await ports.applications.readApplication(tx, command.objectId);
    if (!record(main) || main._id !== command.objectId || main.applicantAccountId !== account.accountId) return { kind: 'forbidden' } as const;
    if (main.status !== 'active' || main.roundId !== command.payload.roundId || main.version !== command.expectedVersion
      || !positive(main.version) || main.version >= Number.MAX_SAFE_INTEGER || !identifier(main.objectId)) return { kind: 'stale-or-invalid' } as const;
    const demand = await ports.readDemand(tx, main.objectId);
    const current = await readCurrentRepairVersion(tx, demand, ports.versions);
    if (!record(demand) || demand._id !== main.objectId || main.demandId !== main.objectId || main.round !== demand.round
      || demand.status !== 'open' || !identifier(demand.ownerAccountId) || demand.ownerAccountId === account.accountId
      || demand.repairApplicationKeyVersion !== 1 || !Array.isArray(demand.applicationIds)
      || !demand.applicationIds.every(identifier) || new Set(demand.applicationIds).size !== demand.applicationIds.length
      || !demand.applicationIds.includes(command.objectId) || !current || current.round._id !== main.roundId
      || !identifier(main.activeRevisionId)) return { kind: 'stale-or-invalid' } as const;
    const revision = await ports.applications.readRevision(tx, main.activeRevisionId);
    if (!matchesRepairApplicationRevision(main, revision, ports.sha256Utf8Hex)
      || (revision.action !== 'submit' && revision.action !== 'reapply')) return { kind: 'stale-or-invalid' } as const;
    const now = ports.nowMilliseconds();
    if (!positive(now)) throw new Error('WITHDRAW_INVALID_CLOCK');
    const version = main.version + 1;
    const revisionId = repairApplicationRevisionId(command.objectId, version, ports.sha256Utf8Hex);
    await claimAccountWriteControl(tx, account.accountId, ports);
    await ports.applications.createRevision(tx, revisionId, { _id: revisionId, applicationId: command.objectId,
      revision: version, version: 1, action: 'withdraw', demandRevisionId: revision.demandRevisionId,
      timeVersion: revision.timeVersion, priceVersion: revision.priceVersion, createdAt: now, updatedAt: now });
    await ports.applications.updateApplication(tx, command.objectId, { status: 'withdrawn', version, activeRevisionId: revisionId, updatedAt: now });
    await ports.notifyPublisher(tx, { applicationId: command.objectId, applicationRevisionId: revisionId,
      roundId: command.payload.roundId, objectId: main.objectId, recipientId: demand.ownerAccountId, createdAtMs: now,
      sourceVersion: version, requestId: command.requestId });
    await ports.createReceipt(tx, claimId, { accountId: account.accountId, objectId: command.objectId,
      operation: command.operation, digest, state: 'withdrawn', version });
    return { kind: 'withdrawn', state: 'withdrawn', version } as const;
  });
}

export async function queryRepairApplicationWithdrawal<T>(input: unknown, ports: IdentityPorts & {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  readonly runReadOnly: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly findBindings: (tx: T, identity: VerifiedWechatIdentity) => Promise<unknown>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
}) {
  const command = parseRepairWithdrawalCommand(input);
  if (!command) return { kind: 'invalid-command' } as const;
  return ports.runReadOnly(async (tx) => {
    const account = await resolveAccountIdentity({ ...ports, findWechatAccountBindings: (identity) => ports.findBindings(tx, identity) });
    if (account.kind !== 'resolved') return { kind: 'forbidden' } as const;
    const { claimId, digest } = withdrawalIdentity(account.accountId, command, ports.sha256Utf8Hex);
    const prior = await ports.readReceipt(tx, claimId);
    return prior === null ? { kind: 'unknown' } as const : withdrawalReceipt(prior, claimId, account.accountId, command, digest);
  });
}

function withdrawalIdentity(accountId: string, command: RepairWithdrawalCommand, sha256: IdempotencySha256Utf8Hex) {
  const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, command.objectId]),
    operation: command.operation, operationKey: command.operationKey }, sha256);
  const digest = sha256(JSON.stringify(['o2o.application.withdraw', 1, command.objectId, command.expectedVersion, command.payload.roundId]));
  if (!key.ok || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('WITHDRAW_INVALID_KEY');
  return { claimId: key.documentId, digest };
}
function withdrawalReceipt(prior: unknown, claimId: string, accountId: string, command: RepairWithdrawalCommand, digest: string) {
  if (!record(prior) || prior._id !== claimId || prior.accountId !== accountId || prior.objectId !== command.objectId
    || prior.operation !== command.operation || prior.state !== 'withdrawn' || !positive(prior.version)) return { kind: 'forbidden' } as const;
  if (prior.digest !== digest) return { kind: 'payload-mismatch' } as const;
  if (!positive(command.expectedVersion) || !Number.isSafeInteger(command.expectedVersion + 1)
    || prior.version !== command.expectedVersion + 1) return { kind: 'forbidden' } as const;
  return { kind: 'withdrawn', state: 'withdrawn', version: prior.version } as const;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function identifier(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
