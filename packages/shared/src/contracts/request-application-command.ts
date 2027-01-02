import { parseCommandEnvelope, type CommandEnvelope } from './command';
import { parseCnyFen, type CnyFen } from './money';
import { parseErrandAdvanceTerms, type ErrandAdvanceTerms } from './errand-advance-terms';
import { parseErrandServiceFee } from './errand-service-fee';
import { validateTrimmedTextRange } from './trimmed-text-range';

export function validateRepairApplicationNote(input: unknown = '') {
  return validateTrimmedTextRange(input, 0, 300);
}

export interface RepairApplicationPayload {
  readonly explanation?: string;
  readonly estimatedServiceFeeYuan?: string;
  readonly acceptedTimeVersion: number;
}

export interface ErrandApplicationPayload {
  readonly explanation?: string;
  readonly acceptedServiceFeeYuan: string;
  readonly advanceTerms: { readonly willingToAdvance: boolean; readonly advanceLimitYuan?: string };
  readonly acceptedTimeVersion: number;
}

export type RepairApplicationCommand = CommandEnvelope<RepairApplicationPayload, 'repair.apply'>;
export type ErrandApplicationCommand = CommandEnvelope<ErrandApplicationPayload, 'errand.apply'>;

export type ParsedRequestApplication =
  | { readonly kind: 'repair'; readonly command: RepairApplicationCommand; readonly estimatedServiceFeeFen?: CnyFen;
      readonly legacyExplanation?: string }
  | { readonly kind: 'errand'; readonly command: ErrandApplicationCommand; readonly acceptedServiceFeeFen: CnyFen; readonly advanceTerms: ErrandAdvanceTerms };

export type ParseRequestApplicationResult =
  | { readonly ok: true; readonly value: ParsedRequestApplication }
  | { readonly ok: false; readonly reason: string };

export interface CurrentErrandApplicationTerms {
  readonly demandVersion: number;
  readonly serviceFeeYuan: string;
  readonly timeVersion: number;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function validExplanation(value: unknown): value is string {
  return typeof value === 'string' && Array.from(value).length <= 300;
}

function validTimeVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Parses applicant-controlled fields only; the server supplies current demand facts and enforces authorization/order. */
export function parseRequestApplicationCommand(input: unknown): ParseRequestApplicationResult {
  const parsedEnvelope = parseCommandEnvelope(input);
  if (!parsedEnvelope.ok) return { ok: false, reason: `command-${parsedEnvelope.reason.code}` };
  const envelope = parsedEnvelope.value;
  if (envelope.expectedVersion === undefined || !Number.isSafeInteger(envelope.expectedVersion) || envelope.expectedVersion < 1) {
    return { ok: false, reason: 'invalid-expected-version' };
  }
  if (!isRecord(envelope.payload)) return { ok: false, reason: 'invalid-payload' };
  const payload = envelope.payload;
  if (envelope.operation === 'repair.apply') {
    const note = validateRepairApplicationNote(payload.explanation);
    if (!note.ok) return { ok: false, reason: 'invalid-explanation' };
    if (Object.keys(payload).some((key) => !['explanation', 'estimatedServiceFeeYuan', 'acceptedTimeVersion'].includes(key))) return { ok: false, reason: 'unexpected-payload-field' };
    if (!Object.hasOwn(payload, 'acceptedTimeVersion') || !validTimeVersion(payload.acceptedTimeVersion)) return { ok: false, reason: 'invalid-time-version' };
    let estimatedServiceFeeFen: CnyFen | undefined;
    if (payload.estimatedServiceFeeYuan !== undefined) {
      const fee = parseCnyFen(payload.estimatedServiceFeeYuan);
      if (!fee.ok) return { ok: false, reason: 'invalid-estimated-service-fee' };
      estimatedServiceFeeFen = fee.value;
    }
    const command: RepairApplicationCommand = { ...envelope, operation: 'repair.apply', payload: {
      ...(note.value ? { explanation: note.value } : {}),
      ...(payload.estimatedServiceFeeYuan === undefined ? {} : { estimatedServiceFeeYuan: payload.estimatedServiceFeeYuan as string }),
      acceptedTimeVersion: payload.acceptedTimeVersion,
    } };
    // Preserve the original spelling only for comparing pre-normalization receipts.
    const legacyExplanation = validExplanation(payload.explanation) && payload.explanation !== command.payload.explanation
      ? payload.explanation : undefined;
    return { ok: true, value: { kind: 'repair', command,
      ...(legacyExplanation === undefined ? {} : { legacyExplanation }),
      ...(estimatedServiceFeeFen === undefined ? {} : { estimatedServiceFeeFen }) } };
  }
  if (envelope.operation === 'errand.apply') {
    if (payload.explanation !== undefined && !validExplanation(payload.explanation)) return { ok: false, reason: 'invalid-explanation' };
    if (Object.keys(payload).some((key) => !['explanation', 'acceptedServiceFeeYuan', 'advanceTerms', 'acceptedTimeVersion'].includes(key))) return { ok: false, reason: 'unexpected-payload-field' };
    if (!Object.hasOwn(payload, 'acceptedTimeVersion') || !validTimeVersion(payload.acceptedTimeVersion)) return { ok: false, reason: 'invalid-time-version' };
    const fee = parseErrandServiceFee(Object.hasOwn(payload, 'acceptedServiceFeeYuan') ? payload.acceptedServiceFeeYuan : undefined);
    if (!fee.ok) return { ok: false, reason: 'invalid-accepted-service-fee' };
    if (!Object.hasOwn(payload, 'advanceTerms') || !isRecord(payload.advanceTerms)) return { ok: false, reason: 'invalid-advance-terms' };
    const terms = parseErrandAdvanceTerms(payload.advanceTerms);
    if (!terms.ok) return { ok: false, reason: 'invalid-advance-terms' };
    const command: ErrandApplicationCommand = { ...envelope, operation: 'errand.apply', payload: {
      ...(payload.explanation === undefined ? {} : { explanation: payload.explanation }),
      acceptedServiceFeeYuan: payload.acceptedServiceFeeYuan as string,
      advanceTerms: { willingToAdvance: terms.value.willingToAdvance, ...(terms.value.willingToAdvance ? { advanceLimitYuan: payload.advanceTerms.advanceLimitYuan as string } : {}) },
      acceptedTimeVersion: payload.acceptedTimeVersion,
    } };
    return { ok: true, value: { kind: 'errand', command, acceptedServiceFeeFen: fee.valueFen, advanceTerms: terms.value } };
  }
  return { ok: false, reason: 'invalid-operation' };
}

/** Compare a parsed acceptance with server-loaded current terms; adapters must do this in the write transaction. */
export function matchesCurrentErrandApplicationTerms(
  command: ErrandApplicationCommand,
  current: CurrentErrandApplicationTerms,
): boolean {
  const currentFee = parseErrandServiceFee(current.serviceFeeYuan);
  const acceptedFee = parseErrandServiceFee(command.payload.acceptedServiceFeeYuan);
  return currentFee.ok
    && acceptedFee.ok
    && command.expectedVersion === current.demandVersion
    && command.payload.acceptedTimeVersion === current.timeVersion
    && acceptedFee.valueFen === currentFee.valueFen;
}

/** Read visibility and logical writes for adapters. This is not proof of DB isolation or authorization. */
export const REQUEST_APPLICATION_BOUNDARY = {
  reads: { publicDemand: 'applicant-and-publisher', applicantApplication: 'applicant-and-publisher', otherApplicants: 'publisher-only' },
  writes: ['application', 'idempotency-result', 'necessary-event-intent'],
  idempotency: 'bind trusted actor + operation + demand + canonical payload; same payload returns original result, different payload rejects',
  versions: 'compare demand expectedVersion, acceptedTimeVersion and accepted service-fee value with server-loaded current terms in one write transaction; every demand edit, including fee changes and restoration to an earlier value, increments the same monotonic demand version; no separate fee version exists',
  ordering: 'first successful valid application creates order; edit preserves it; withdraw then reapply creates a new order',
  uniqueness: 'one active application per trusted natural person and demand',
} as const;
