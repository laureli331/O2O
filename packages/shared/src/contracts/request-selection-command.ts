import { parseCommandEnvelope, type CommandEnvelope } from './command';
import { parseErrandServiceFee } from './errand-service-fee';
import { CURRENT_COMMISSION_POLICY } from './commission-policy';

export interface RequestSelectionPayload {
  readonly applicationId: string;
  readonly acceptedTimeVersion: number;
  readonly applicationVersion?: number;
  readonly applicationRevisionId?: string;
}

export type RequestSelectionCommand = CommandEnvelope<RequestSelectionPayload, 'request.select'>;

export type ParseRequestSelectionResult =
  | { readonly ok: true; readonly value: RequestSelectionCommand }
  | { readonly ok: false; readonly reason: string };

/** Client intent only: selecting an application and accepting the displayed time version. */
export function parseRequestSelectionCommand(input: unknown): ParseRequestSelectionResult {
  let parsed: ReturnType<typeof parseCommandEnvelope>;
  try { parsed = parseCommandEnvelope(input); } catch { return { ok: false, reason: 'invalid-payload' }; }
  if (!parsed.ok) return { ok: false, reason: `command-${parsed.reason.code}` };
  const envelope = parsed.value;
  if (envelope.operation !== 'request.select') return { ok: false, reason: 'invalid-operation' };
  if (envelope.expectedVersion === undefined || !Number.isSafeInteger(envelope.expectedVersion) || envelope.expectedVersion < 1) {
    return { ok: false, reason: 'invalid-expected-version' };
  }
  const payload = envelope.payload;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { ok: false, reason: 'invalid-payload' };
  const fields = payload as Record<string, unknown>;
  try {
    if (Object.keys(fields).some((field) => !['applicationId', 'acceptedTimeVersion', 'applicationVersion', 'applicationRevisionId'].includes(field))) return { ok: false, reason: 'unexpected-payload-field' };
    if (!Object.hasOwn(fields, 'applicationId')) return { ok: false, reason: 'invalid-application-id' };
    if (!Object.hasOwn(fields, 'acceptedTimeVersion')) return { ok: false, reason: 'invalid-time-version' };
    const applicationId = fields.applicationId;
    const acceptedTimeVersion = fields.acceptedTimeVersion;
    const hasVersion = Object.hasOwn(fields, 'applicationVersion');
    const hasRevision = Object.hasOwn(fields, 'applicationRevisionId');
    const applicationVersion = hasVersion ? fields.applicationVersion : undefined;
    const applicationRevisionId = hasRevision ? fields.applicationRevisionId : undefined;
    if (typeof applicationId !== 'string' || !applicationId.trim()) return { ok: false, reason: 'invalid-application-id' };
    if (typeof acceptedTimeVersion !== 'number' || !Number.isSafeInteger(acceptedTimeVersion) || acceptedTimeVersion < 1) {
      return { ok: false, reason: 'invalid-time-version' };
    }
    if (hasVersion !== hasRevision || (hasVersion && (typeof applicationVersion !== 'number'
      || !Number.isSafeInteger(applicationVersion) || applicationVersion < 1 || typeof applicationRevisionId !== 'string'
      || !applicationRevisionId || applicationRevisionId.trim() !== applicationRevisionId))) return { ok: false, reason: 'invalid-application-version' };
    return { ok: true, value: { ...envelope, operation: 'request.select', payload: { applicationId, acceptedTimeVersion,
      ...(hasVersion ? { applicationVersion: applicationVersion as number, applicationRevisionId: applicationRevisionId as string } : {}) } } };
  } catch { return { ok: false, reason: 'invalid-payload' }; }
}

export interface CurrentSelectionFacts {
  readonly demandId: string;
  readonly applicationDemandId: string;
  readonly demandVersion: number;
  readonly timeVersion: number;
  /** Versions the selected applicant accepted when this application was last made effective. */
  readonly applicationAcceptedDemandVersion: number;
  readonly applicationAcceptedTimeVersion: number;
  readonly serviceStartsAtEpochMs: number;
  readonly serviceExpiresAtEpochMs: number;
  readonly trustedNowEpochMs: number;
  readonly applicationId: string;
  readonly applicationIsActive: boolean;
  readonly applicationActorId: string;
  readonly demandKind: string;
  readonly repairRoundId?: string;
  readonly repairDemandRevisionId?: string;
  readonly repairApplicationRevisionId?: string;
  readonly repairApplicationVersion?: number;
  readonly errandFeeYuan?: string;
  readonly acceptedErrandFeeYuan?: string;
}

/** Pure matching predicate; facts must be loaded from trusted context within the eventual transaction. */
export function matchesCurrentSelectionFacts(command: RequestSelectionCommand, facts: CurrentSelectionFacts): boolean {
  if (facts.demandKind !== 'repair' && facts.demandKind !== 'errand') return false;
  const validTimes = Number.isSafeInteger(facts.serviceStartsAtEpochMs)
    && Number.isSafeInteger(facts.serviceExpiresAtEpochMs)
    && Number.isSafeInteger(facts.trustedNowEpochMs)
    && facts.serviceStartsAtEpochMs > facts.trustedNowEpochMs
    && facts.serviceExpiresAtEpochMs > facts.serviceStartsAtEpochMs
    && facts.serviceExpiresAtEpochMs - facts.trustedNowEpochMs <= 720 * 60 * 60 * 1000;
  let errandFeeMatches = facts.demandKind === 'repair';
  if (facts.demandKind === 'errand' && facts.errandFeeYuan !== undefined && facts.acceptedErrandFeeYuan !== undefined) {
    const currentFee = parseErrandServiceFee(facts.errandFeeYuan);
    const acceptedFee = parseErrandServiceFee(facts.acceptedErrandFeeYuan);
    errandFeeMatches = currentFee.ok && acceptedFee.ok && currentFee.valueFen === acceptedFee.valueFen;
  }
  return command.objectId.length > 0
    && (facts.demandKind === 'repair'
      ? Number.isSafeInteger(facts.repairApplicationVersion) && (facts.repairApplicationVersion ?? 0) > 0
        && command.payload.applicationVersion === facts.repairApplicationVersion
        && typeof facts.repairApplicationRevisionId === 'string' && facts.repairApplicationRevisionId.length > 0
        && command.payload.applicationRevisionId === facts.repairApplicationRevisionId
      : facts.repairApplicationVersion !== undefined
        ? Number.isSafeInteger(facts.repairApplicationVersion) && facts.repairApplicationVersion > 0
          && command.payload.applicationVersion === facts.repairApplicationVersion
          && typeof facts.repairApplicationRevisionId === 'string' && facts.repairApplicationRevisionId.length > 0
          && command.payload.applicationRevisionId === facts.repairApplicationRevisionId
        : command.payload.applicationVersion === undefined && command.payload.applicationRevisionId === undefined)
    && facts.demandId === command.objectId
    && facts.applicationDemandId === facts.demandId
    && command.expectedVersion === facts.demandVersion
    && command.payload.acceptedTimeVersion === facts.timeVersion
    && facts.applicationAcceptedDemandVersion === facts.demandVersion
    && facts.applicationAcceptedTimeVersion === facts.timeVersion
    && command.payload.applicationId === facts.applicationId
    && facts.applicationIsActive === true
    && typeof facts.applicationActorId === 'string'
    && facts.applicationActorId.trim().length > 0
    && validTimes
    && errandFeeMatches;
}

/** Logical adapter contract only; no database isolation, authorization, or delivery guarantee is claimed. */
export const REQUEST_SELECTION_BOUNDARY = {
  trustedFacts: ['authenticated publisher identity', 'demand ownership and current status', 'active application ownership and accepted terms', 'server clock', 'current demand/time versions', 'commission configuration version and lock rule'],
  writes: ['unique selected transaction', 'demand selected status/version', 'selected application status', 'contact/address authorization snapshot', 'commission rate/cap snapshot at confirmed selection', 'idempotency result', 'notification intent/outbox event'],
  atomicity: 'selection, transaction, authorization snapshot, commission snapshot, and idempotency result must commit in one platform-supported transaction; notification delivery is asynchronous and cannot roll back committed selection',
  idempotency: 'bind trusted actor + operation + demand + canonical payload; replay returns original result; changed payload under same key rejects',
  concurrency: 'unique constraint or conditional transaction allows one selected application per demand; parse/match functions do not establish this guarantee',
  unknownCommit: 'query by idempotency key and authoritative demand/transaction state before retry; never report failure or success from timeout alone',
  evidence: 'logical contract only; physical indexes/transaction limits, two-actor concurrency, authorization revocation, notification recovery, and unknown-commit recovery require SP18 platform evidence',
  commissionLock: 'lock the trusted commission configuration version, rate, and cap on successful publisher selection',
  commissionPolicyVersion: CURRENT_COMMISSION_POLICY.version,
  commissionTerms: {
    repair: CURRENT_COMMISSION_POLICY.terms.repair,
    errand: CURRENT_COMMISSION_POLICY.terms.errand,
  },
} as const;
