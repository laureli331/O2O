import { parseRequestSelectionCommand } from '../../../../packages/shared/src/contracts/request-selection-command';
import { createLocalSp09RequestSelection } from '../adapters/request-selection-sp09-local';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN } from '../adapters/private-address-book-cloudbase-transaction-runner';

type SelectionService = ReturnType<typeof createLocalSp09RequestSelection>;
type SelectionOutcome = Awaited<ReturnType<SelectionService['submit'] | SelectionService['query']>>;

type SelectionEntryResult =
  | { readonly status: 'succeeded'; readonly requestId: string; readonly round: number; readonly transactionId: string }
  | { readonly status: 'unknown'; readonly requestId: string }
  | { readonly status: 'failed'; readonly requestId: string; readonly code: 'selection-unavailable' }
  | { readonly status: 'rejected'; readonly code: 'unverified-invocation' | 'invalid-command' }
  | { readonly status: 'rejected'; readonly requestId: string; readonly code: 'forbidden' | 'stale-or-invalid' | 'payload-mismatch' | 'write-conflict' };

type LocalSelectionOptions = Omit<Parameters<typeof createLocalSp09RequestSelection>[1], 'getWXContext'> & {
  readonly expectedEnvironmentId: string;
  /** Host-only verifier. The host must actually verify invocation origin and context before returning these facts. */
  readonly readVerifiedInvocation: (runtimeContext: unknown) => unknown;
};

/** Offline entrypoint candidate. There is no CloudBase runtime registration or default verifier. */
export function createLocalRequestSelectionEntrypoints(
  database: Parameters<typeof createLocalSp09RequestSelection>[0],
  { expectedEnvironmentId, readVerifiedInvocation, ...options }: LocalSelectionOptions,
) {
  if (!/^wx[0-9a-f]{16}$/.test(options.expectedWechatAppId) || !validId(expectedEnvironmentId)) {
    throw new Error('SELECTION_INVALID_ENTRYPOINT_CONFIGURATION');
  }

  async function handle(mode: 'submit' | 'query', input: unknown, runtimeContext: unknown): Promise<SelectionEntryResult> {
    let identity;
    try {
      identity = verifiedWechatIdentity(readVerifiedInvocation(runtimeContext), options.expectedWechatAppId, expectedEnvironmentId);
    } catch {
      return { status: 'rejected', code: 'unverified-invocation' };
    }
    if (!identity) return { status: 'rejected', code: 'unverified-invocation' };
    const parsed = parseRequestSelectionCommand(input);
    if (!parsed.ok) return { status: 'rejected', code: 'invalid-command' };
    const { requestId } = parsed.value;

    try {
      const service = createLocalSp09RequestSelection(database, { ...options, getWXContext: () => identity });
      return toEntryResult(await service[mode](parsed.value), requestId);
    } catch (error) {
      if (mode === 'submit' && isRecord(error) && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown', requestId };
      }
      if (mode === 'submit' && error instanceof Error && error.message === 'SELECTION_WRITE_CONFLICT') {
        return { status: 'rejected', requestId, code: 'write-conflict' };
      }
      return { status: 'failed', requestId, code: 'selection-unavailable' };
    }
  }

  return {
    submit: (input: unknown, runtimeContext: unknown) => handle('submit', input, runtimeContext),
    query: (input: unknown, runtimeContext: unknown) => handle('query', input, runtimeContext),
  };
}

function toEntryResult(outcome: SelectionOutcome, requestId: string): SelectionEntryResult {
  switch (outcome.kind) {
    case 'selected':
    case 'replayed':
      return { status: 'succeeded', requestId: outcome.requestId, round: outcome.round, transactionId: outcome.transactionId };
    case 'unknown':
      return { status: 'unknown', requestId };
    case 'invalid-command':
      return { status: 'rejected', code: 'invalid-command' };
    default:
      return { status: 'rejected', requestId, code: outcome.kind };
  }
}

function verifiedWechatIdentity(facts: unknown, expectedAppId: string, expectedEnvironmentId: string) {
  if (!isRecord(facts) || !['source', 'appId', 'environmentId', 'openId'].every((field) => Object.hasOwn(facts, field))
    || facts.source !== 'wechat-mini-program' || facts.appId !== expectedAppId
    || facts.environmentId !== expectedEnvironmentId || !validId(facts.openId)) return null;
  return { APPID: expectedAppId, OPENID: facts.openId };
}

function validId(input: unknown): input is string {
  return typeof input === 'string' && input.length > 0 && input.trim() === input;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
