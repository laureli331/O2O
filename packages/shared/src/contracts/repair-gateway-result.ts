import type { CommandErrorCategory, CommandResult } from './result';

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function rejected(requestId: string, category: CommandErrorCategory, code: string): CommandResult<never> {
  return { status: 'rejected', requestId, error: { category, code, requestId } };
}

export function formatRepairWithdrawalOutcome(outcome: unknown, requestId: string): CommandResult<unknown> {
  if (!record(outcome) || outcome.status === 'unknown') return { status: 'unknown', requestId };
  if (outcome.status === 'rejected') {
    if (outcome.code === 'write-failed') return { status: 'unknown', requestId };
    const category = outcome.code === 'unverified-invocation' ? 'unauthenticated'
      : outcome.code === 'forbidden' ? 'forbidden' : outcome.code === 'stale-or-invalid' ? 'version-conflict' : 'business-rejected';
    return rejected(requestId, category, 'WITHDRAW_REJECTED');
  }
  if (outcome.status === 'succeeded' && record(outcome.result) && outcome.result.kind === 'withdrawn'
    && outcome.result.state === 'withdrawn' && positive(outcome.result.version)) {
    const originalId = outcome.result.originalRequestId;
    if (originalId !== undefined && !id(originalId)) return { status: 'unknown', requestId };
    return { status: 'succeeded', requestId: originalId ?? requestId, value: { state: 'withdrawn', version: outcome.result.version } };
  }
  return { status: 'unknown', requestId };
}

export function formatRepairWithdrawalLookup(outcome: unknown, requestId: string): CommandResult<unknown> {
  if (record(outcome) && outcome.kind === 'found' && record(outcome.original)) {
    const original = outcome.original;
    if (original.status === 'succeeded' && id(original.requestId) && record(original.value)
      && original.value.state === 'withdrawn' && positive(original.value.version)) {
      return { status: 'succeeded', requestId, value: { original: { status: 'succeeded', requestId: original.requestId,
        value: { state: 'withdrawn', version: original.value.version } } } };
    }
  }
  return { status: 'unknown', requestId };
}

/** The local diagnostic route exposes only explicitly recognized candidate projections. */
export function formatRepairCandidateOutcome(outcome: unknown, requestId: string): CommandResult<unknown> {
  if (!record(outcome) || outcome.status === 'unknown' || outcome.kind === 'unknown') return { status: 'unknown', requestId };
  if (outcome.status === 'rejected' || (typeof outcome.kind === 'string'
    && ['forbidden', 'invalid-command', 'payload-mismatch', 'stale-or-invalid'].includes(outcome.kind))) {
    return rejected(requestId, 'business-rejected', 'CANDIDATE_REJECTED');
  }
  const result = outcome.status === 'succeeded' ? outcome.result : outcome.kind === 'replayed' ? outcome.result : outcome;
  if (record(result) && (result.kind === 'publication' || result.kind === 'application') && id(result.resultId)) {
    return { status: 'succeeded', requestId, value: { kind: result.kind, resultId: result.resultId } };
  }
  if (record(result) && result.kind === 'withdrawn' && result.state === 'withdrawn' && positive(result.version)) {
    return { status: 'succeeded', requestId, value: { kind: 'withdrawn', state: 'withdrawn', version: result.version } };
  }
  if (outcome.status === 'succeeded' && id(outcome.transactionId) && positive(outcome.round)) {
    return { status: 'succeeded', requestId, value: { round: outcome.round, transactionId: outcome.transactionId } };
  }
  return { status: 'unknown', requestId };
}
