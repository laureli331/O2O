import { createLocalRequestSelectionEntrypoints } from '../../apps/cloud-functions/src/entrypoints/request-selection-local';
import { deliverLocalSelectionNotice } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-effects';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN,
  createCloudBasePrivateAddressBookTransactionRunner } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import { createCloudBaseLocalRequestWriteEntrypoint, createCloudBaseLocalRequestWriteQuery } from '../../apps/cloud-functions/src/adapters/request-writes-cloudbase';

export const expectedWechatAppId = 'wx2414399d423dfb65';
export const expectedEnvironmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';

type Database = Parameters<typeof createLocalRequestSelectionEntrypoints>[0];
type RuntimeOptions = Omit<Parameters<typeof createLocalRequestSelectionEntrypoints>[1], 'expectedWechatAppId' | 'expectedEnvironmentId'>;
type WriteOptions = Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[4];
type RepairOptions = NonNullable<Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[5]>;
type WriteQueryOptions = Omit<Parameters<typeof createCloudBaseLocalRequestWriteQuery>[0], 'expectedWechatAppId' | 'expectedEnvironmentId'>;

/** No verified CloudBase host binding is part of this candidate. */
export function main() {
  return { status: 'rejected', code: 'runtime-verification-unavailable' } as const;
}

export function bindSelectionCandidate(mode: 'submit' | 'query', database: Database, options: RuntimeOptions) {
  const entrypoints = createLocalRequestSelectionEntrypoints(database, { ...options, expectedWechatAppId, expectedEnvironmentId });
  return entrypoints[mode];
}

export function bindWriteCandidate(database: Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[0],
  collections: Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[1],
  time: Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[2],
  digest: Parameters<typeof createCloudBaseLocalRequestWriteEntrypoint>[3], options: WriteOptions, repair?: RepairOptions) {
  if (repair !== undefined && (!repair || typeof repair.resolvePublicationFacts !== 'function')) {
    throw new Error('REQUEST_WRITE_INVALID_REPAIR_CONFIGURATION');
  }
  return createCloudBaseLocalRequestWriteEntrypoint(database, collections, time, digest,
    { ...options, expectedWechatAppId, expectedEnvironmentId }, repair);
}

/** Independent original-key lookup. It never invokes the write entrypoint. */
export function bindWriteQueryCandidate(options: WriteQueryOptions) {
  const query = createCloudBaseLocalRequestWriteQuery({ ...options, expectedWechatAppId, expectedEnvironmentId });
  return async (input: unknown, context: unknown) => {
    try { return await query(input, context); }
    catch { return { kind: 'unknown' } as const; }
  };
}

export function bindNoticeCandidate(database: Database, options: {
  readonly readVerifiedInternalInvocation: (runtimeContext: unknown) => unknown;
  readonly nowMilliseconds: () => number;
}) {
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  return async (intentId: unknown, runtimeContext: unknown) => {
    try {
      const invocation = options.readVerifiedInternalInvocation(runtimeContext);
      if (typeof invocation !== 'object' || invocation === null || Array.isArray(invocation)
        || !Object.hasOwn(invocation, 'environmentId') || !('environmentId' in invocation) || invocation.environmentId !== expectedEnvironmentId
        || !Object.hasOwn(invocation, 'scope') || !('scope' in invocation) || invocation.scope !== 'tx02-notice-consume') {
        return { status: 'rejected', code: 'unverified-invocation' } as const;
      }
    } catch {
      return { status: 'rejected', code: 'unverified-invocation' } as const;
    }
    if (typeof intentId !== 'string' || !/^sel_outbox_[a-f0-9]{64}$/.test(intentId)) {
      return { status: 'rejected', code: 'invalid-intent-id' } as const;
    }
    try {
      return await runAtomic((tx) => deliverLocalSelectionNotice(tx, intentId, options.nowMilliseconds()));
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown' } as const;
      }
      return { status: 'failed', code: 'notice-unavailable' } as const;
    }
  };
}
