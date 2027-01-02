import { CURRENT_COMMISSION_POLICY } from '../contracts/commission-policy';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import {
  matchesCurrentSelectionFacts,
  parseRequestSelectionCommand,
  type CurrentSelectionFacts,
  type RequestSelectionCommand,
} from '../contracts/request-selection-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts, type VerifiedWechatIdentity } from './resolve-account-identity';

type SelectionIdentityPorts = Pick<ResolveAccountIdentityPorts, 'expectedWechatAppId' | 'readVerifiedWechatIdentity'>;

interface SelectionDemand {
  readonly objectId: string;
  readonly ownerAccountId: string;
  readonly round: number;
  readonly version: number;
  readonly openForSelection: boolean;
  readonly kind?: unknown;
}

interface SelectionReceipt {
  readonly accountId: string;
  readonly objectId: string;
  readonly requestId: string;
  readonly digest: string;
  readonly round: number;
  readonly transactionId: string;
  readonly applicationVersion?: number;
  readonly applicationRevisionId?: string;
}

interface SelectedTrade {
  readonly objectId: string;
  readonly round: number;
  readonly publisherAccountId: string;
  readonly applicationId: string;
  readonly applicantAccountId: string;
  readonly commissionPolicyVersion: string;
  readonly commissionTerms: (typeof CURRENT_COMMISSION_POLICY.terms)['repair' | 'errand'];
  readonly roundId?: string;
  readonly demandRevisionId?: string;
  readonly applicationRevisionId?: string;
  readonly applicationVersion?: number;
}

export interface SelectionCommitContext {
  readonly kind: 'repair' | 'errand';
  readonly confirmedAtMs: number;
  readonly sourceVersion: number;
  readonly requestId: string;
}

export interface RequestSelectionWritePorts<T> extends SelectionIdentityPorts, AccountWriteControlStore<T> {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  readonly nowMilliseconds: () => number;
  /** Return only after a confirmed commit. Any throw from the callback requires rollback. Do not retry an uncertain commit. */
  readonly runAtomic: <R>(work: (transaction: T) => Promise<R>) => Promise<R>;
  readonly findBindingsForWrite: (transaction: T, identity: VerifiedWechatIdentity) => Promise<unknown>;
  readonly readDemandForWrite: (transaction: T, objectId: string) => Promise<SelectionDemand | null>;
  /** Read the current publisher eligibility in the same snapshot as the shared control record. */
  readonly readPublisherQualification: (transaction: T, accountId: string) => Promise<unknown>;
  /** Load the application and its accepted terms for this demand and service round. */
  readonly readSelectionFacts: (transaction: T, demand: SelectionDemand, applicationId: string) => Promise<Omit<CurrentSelectionFacts, 'trustedNowEpochMs'> | null>;
  readonly readOriginalForWrite: (transaction: T, claimId: string) => Promise<unknown>;
  /** Update only the same open demand round and version. */
  readonly selectDemandIfCurrent: (transaction: T, demand: SelectionDemand) => Promise<unknown>;
  /** Update only the still-active application with the same trusted identity and accepted terms. */
  readonly selectApplicationIfCurrent: (transaction: T, demand: SelectionDemand, facts: CurrentSelectionFacts) => Promise<unknown>;
  /** Create only. Enforce uniqueness on objectId and round. */
  readonly insertTrade: (transaction: T, trade: SelectedTrade) => Promise<string>;
  /** Write only the contact/address permissions required for this transaction. */
  readonly insertAuthorization: (transaction: T, transactionId: string, trade: SelectedTrade, context: SelectionCommitContext) => Promise<void>;
  readonly insertNotificationIntent: (transaction: T, transactionId: string, trade: SelectedTrade, context: SelectionCommitContext) => Promise<void>;
  /** Create only and throw if the insert is not confirmed. */
  readonly insertOriginal: (transaction: T, claimId: string, receipt: SelectionReceipt) => Promise<void>;
}

export interface RequestSelectionQueryPorts<T> extends SelectionIdentityPorts {
  readonly sha256Utf8Hex: IdempotencySha256Utf8Hex;
  /** Read the binding, object access and receipt in one consistent view, with no write control claim. */
  readonly runReadOnly: <R>(work: (view: T) => Promise<R>) => Promise<R>;
  readonly findBindingsForRead: (view: T, identity: VerifiedWechatIdentity) => Promise<unknown>;
  readonly readAuthorizedOriginal: (view: T, accountId: string, objectId: string, claimId: string) => Promise<
    | { readonly kind: 'forbidden' }
    | { readonly kind: 'allowed'; readonly original: unknown }
  >;
}

export async function submitRequestSelection<T>(input: unknown, ports: RequestSelectionWritePorts<T>) {
  const parsed = parseRequestSelectionCommand(input);
  if (!parsed.ok) return { kind: 'invalid-command', reason: parsed.reason } as const;
  const command = parsed.value;
  let started = false;
  return ports.runAtomic(async (transaction) => {
    if (started) throw new Error('SELECTION_TRANSACTION_REENTERED');
    started = true;
    const identity = await resolveAccountIdentity({
      expectedWechatAppId: ports.expectedWechatAppId,
      readVerifiedWechatIdentity: () => ports.readVerifiedWechatIdentity(),
      findWechatAccountBindings: (principal) => ports.findBindingsForWrite(transaction, principal),
    });
    if (identity.kind !== 'resolved') return { kind: 'forbidden' } as const;
    const { accountId } = identity;
    const demand = await ports.readDemandForWrite(transaction, command.objectId);
    if (!demand || demand.ownerAccountId !== accountId || demand.objectId !== command.objectId) return { kind: 'forbidden' } as const;
    if (demand.kind === 'repair' && command.payload.applicationVersion === undefined) return { kind: 'stale-or-invalid' } as const;

    const { claimId, digest } = selectionIdentity(accountId, command, ports.sha256Utf8Hex);
    const original = await ports.readOriginalForWrite(transaction, claimId);
    if (original !== null) return readReceipt(original, accountId, command.objectId, digest, command.payload);
    const qualification = await ports.readPublisherQualification(transaction, accountId);
    if (!evaluateAccountQualification(accountId, qualification).qualified) return { kind: 'forbidden' } as const;
    if (demand.openForSelection !== true || !positiveInteger(demand.round)
      || demand.version !== command.expectedVersion || demand.version >= Number.MAX_SAFE_INTEGER) {
      return { kind: 'stale-or-invalid' } as const;
    }
    const current = await ports.readSelectionFacts(transaction, demand, command.payload.applicationId);
    if (!current || current.demandVersion !== demand.version) return { kind: 'stale-or-invalid' } as const;
    const trustedNowEpochMs = ports.nowMilliseconds();
    if (!Number.isSafeInteger(trustedNowEpochMs) || trustedNowEpochMs < 0) throw new Error('SELECTION_INVALID_SERVER_TIME');
    const facts = { ...current, trustedNowEpochMs };
    const { demandKind } = facts;
    if ((demandKind !== 'repair' && demandKind !== 'errand') || facts.applicationActorId === accountId
      || ((demandKind === 'repair' || facts.repairApplicationVersion !== undefined) && !identifier(facts.repairApplicationRevisionId))
      || !matchesCurrentSelectionFacts(command, facts)) {
      return { kind: 'stale-or-invalid' } as const;
    }

    const trade = {
      objectId: command.objectId, round: demand.round, publisherAccountId: accountId,
      applicationId: facts.applicationId, applicantAccountId: facts.applicationActorId,
      commissionPolicyVersion: CURRENT_COMMISSION_POLICY.version, commissionTerms: CURRENT_COMMISSION_POLICY.terms[demandKind],
      ...((demandKind === 'repair' || demandKind === 'errand') && facts.repairRoundId && facts.repairDemandRevisionId && facts.repairApplicationRevisionId
        ? { roundId: facts.repairRoundId, demandRevisionId: facts.repairDemandRevisionId,
          applicationRevisionId: facts.repairApplicationRevisionId, applicationVersion: facts.repairApplicationVersion } : {}),
    };
    await claimAccountWriteControl(transaction, accountId, ports);
    if (await ports.selectDemandIfCurrent(transaction, demand) !== 1
      || await ports.selectApplicationIfCurrent(transaction, demand, facts) !== 1) {
      throw new Error('SELECTION_WRITE_CONFLICT');
    }
    const transactionId = await ports.insertTrade(transaction, trade);
    if (!identifier(transactionId)) throw new Error('SELECTION_TRADE_UNCONFIRMED');
    const commitContext: SelectionCommitContext = { kind: demandKind, confirmedAtMs: trustedNowEpochMs,
      sourceVersion: demand.version + 1, requestId: command.requestId };
    await ports.insertAuthorization(transaction, transactionId, trade, commitContext);
    await ports.insertNotificationIntent(transaction, transactionId, trade, commitContext);
    await ports.insertOriginal(transaction, claimId, {
      accountId, objectId: command.objectId, requestId: command.requestId, digest, round: demand.round, transactionId,
      ...(command.payload.applicationVersion !== undefined ? { applicationVersion: command.payload.applicationVersion,
        applicationRevisionId: command.payload.applicationRevisionId } : {}),
    });
    return { kind: 'selected', requestId: command.requestId, round: demand.round, transactionId } as const;
  });
}

export async function queryRequestSelection<T>(input: unknown, ports: RequestSelectionQueryPorts<T>) {
  const parsed = parseRequestSelectionCommand(input);
  if (!parsed.ok) return { kind: 'invalid-command', reason: parsed.reason } as const;
  const command = parsed.value;
  return ports.runReadOnly(async (view) => {
    const identity = await resolveAccountIdentity({
      expectedWechatAppId: ports.expectedWechatAppId,
      readVerifiedWechatIdentity: () => ports.readVerifiedWechatIdentity(),
      findWechatAccountBindings: (principal) => ports.findBindingsForRead(view, principal),
    });
    if (identity.kind !== 'resolved') return { kind: 'forbidden' } as const;
    const { accountId } = identity;
    const { claimId, digest } = selectionIdentity(accountId, command, ports.sha256Utf8Hex);
    const access = await ports.readAuthorizedOriginal(view, accountId, command.objectId, claimId);
    if (access.kind === 'forbidden') return access;
    return access.original === null ? { kind: 'unknown', requestId: command.requestId } as const
      : readReceipt(access.original, accountId, command.objectId, digest, command.payload);
  });
}

function selectionIdentity(accountId: string, command: RequestSelectionCommand, sha256: IdempotencySha256Utf8Hex) {
  const { objectId, operation, operationKey, expectedVersion, payload } = command;
  const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, objectId]), operation, operationKey }, sha256);
  const digest = sha256(JSON.stringify(['o2o.request.select', 1, expectedVersion, payload.applicationId, payload.acceptedTimeVersion,
    ...(payload.applicationVersion === undefined ? [] : [payload.applicationVersion, payload.applicationRevisionId])]));
  if (!key.ok || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('SELECTION_INVALID_IDEMPOTENCY');
  return { claimId: key.documentId, digest };
}

function readReceipt(original: unknown, accountId: string, objectId: string, digest: string,
  payload: RequestSelectionCommand['payload']) {
  if (typeof original !== 'object' || original === null || Array.isArray(original)
    || !('accountId' in original) || original.accountId !== accountId
    || !('objectId' in original) || original.objectId !== objectId
    || !('requestId' in original) || !identifier(original.requestId)
    || !('transactionId' in original) || !identifier(original.transactionId)
    || !('round' in original) || !positiveInteger(original.round)
    || !('digest' in original) || typeof original.digest !== 'string' || !/^[a-f0-9]{64}$/.test(original.digest)) {
    throw new Error('SELECTION_INVALID_ORIGINAL');
  }
  if (original.digest !== digest) return { kind: 'payload-mismatch' } as const;
  if (payload.applicationVersion !== undefined && (!('applicationVersion' in original)
    || original.applicationVersion !== payload.applicationVersion || !('applicationRevisionId' in original)
    || original.applicationRevisionId !== payload.applicationRevisionId)) throw new Error('SELECTION_INVALID_ORIGINAL');
  return { kind: 'replayed', requestId: original.requestId, round: original.round, transactionId: original.transactionId } as const;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
