import {
  runNewQualifiedRequestCommand,
  type RunNewQualifiedRequestCommandPorts,
  type NewWorkRequestCommand,
} from '../../../../packages/shared/src/application/run-new-qualified-request-command';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN } from '../adapters/private-address-book-cloudbase-transaction-runner';
import { readVerifiedInvocationIdentity } from './verified-invocation-identity';

export type LocalRequestWriteResult =
  | { readonly status: 'succeeded'; readonly result: unknown }
  | { readonly status: 'unknown' }
  | { readonly status: 'rejected'; readonly code: string };

type WriteOptions<T> = Omit<RunNewQualifiedRequestCommandPorts<T>, 'readVerifiedWechatIdentity'> & {
  readonly expectedEnvironmentId: string;
  /** The host must verify origin, app, environment and caller before returning these facts. */
  readonly readVerifiedInvocation: (runtimeContext: unknown) => unknown;
  readonly persist: (transaction: T, accountId: string, command: NewWorkRequestCommand) => Promise<unknown>;
};

/** Offline candidate entrypoint; it has no runtime registration or default identity verifier. */
export function createLocalRequestWriteEntrypoint<T>(options: WriteOptions<T>) {
  if (!/^wx[0-9a-f]{16}$/.test(options.expectedWechatAppId)
    || !validId(options.expectedEnvironmentId)) throw new Error('REQUEST_WRITE_INVALID_CONFIGURATION');

  return async (input: unknown, runtimeContext: unknown): Promise<LocalRequestWriteResult> => {
    let facts: unknown;
    try { facts = options.readVerifiedInvocation(runtimeContext); }
    catch { return { status: 'rejected', code: 'unverified-invocation' }; }
    const identity = readVerifiedInvocationIdentity(facts, options.expectedWechatAppId, options.expectedEnvironmentId);
    if (!identity) {
      return { status: 'rejected', code: 'unverified-invocation' };
    }
    try {
      const result = await runNewQualifiedRequestCommand(input, {
        ...options,
        readVerifiedWechatIdentity: async () => ({ appId: identity.appId, openId: identity.openId }),
      }, (transaction, accountId, command) => options.persist(transaction, accountId, command));
      return result.kind === 'handled'
        ? { status: 'succeeded', result: result.result }
        : { status: 'rejected', code: result.kind };
    } catch (error) {
      if (isRecord(error) && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) return { status: 'unknown' };
      return { status: 'rejected', code: 'write-failed' };
    }
  };
}

function isRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
