import { createLocalRequestSelectionEntrypoints } from '../../apps/cloud-functions/src/entrypoints/request-selection-local';
import { deliverLocalSelectionNotice } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-effects';
import { CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN,
  createCloudBasePrivateAddressBookTransactionRunner } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import { createCloudBaseLocalRequestWriteEntrypoint, createCloudBaseLocalRequestWriteQuery, createCloudBaseRepairWithdrawalResultQuery } from '../../apps/cloud-functions/src/adapters/request-writes-cloudbase';
import { createCloudBaseWithdrawalNoticePorts, type WithdrawalNoticeCollections } from '../../apps/cloud-functions/src/adapters/repair-withdrawal-notice-cloudbase';
import { readVerifiedInvocationIdentity } from '../../apps/cloud-functions/src/entrypoints/verified-invocation-identity';
import { createWechatRepairEntrypoint } from '../../apps/cloud-functions/src/entrypoints/repair-wechat-local';
import { resolveAccountIdentity } from '../../packages/shared/src/application/resolve-account-identity';
import { consumeRepairWithdrawalNotice, queryRepairWithdrawalNotice, readOwnRepairWithdrawalNotice, isWithdrawalEventId, isWithdrawalNoticeId } from '../../packages/shared/src/application/repair-withdrawal-notice';
import { sha256Utf8Hex } from '../../apps/cloud-functions/src/adapters/sha256-utf8';
import type { SelectionTransaction } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-submit';
import { createCloudBaseInboxPorts, type InboxConfiguration } from '../../apps/cloud-functions/src/adapters/notification-inbox-cloudbase';
import { listInbox, markInboxRead, getInboxOriginalResult } from '../../packages/shared/src/application/notification-inbox';
import { createLocalNotificationRouter } from '../../apps/cloud-functions/src/entrypoints/notification-router-local';
import { createLocalApiGateway, type GatewayFallback } from '../../apps/cloud-functions/src/entrypoints/api-gateway-local';
import { createLocalRepairRouter } from '../../apps/cloud-functions/src/entrypoints/repair-router-local';
import { createCloudBaseRepairPublicGateway, type RepairPublicTrustedPorts } from '../../apps/cloud-functions/src/adapters/repair-public-cloudbase';
import { createCloudBaseSp09AccountAccess, sp09IdentityCollections } from '../../apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase';
import type { AccountWriteControlStore } from '../../packages/shared/src/application/claim-account-write-control';
import { parseOperationResultQuery } from '../../packages/shared/src/contracts/operation-result-query';
import { parseRepairFeeRequest } from '../../packages/shared/src/contracts/repair-public-command';
import { trialDecisionSnapshot } from '../../packages/shared/src/application/repair-fee';
import { singleTradeHost, type TrialLedger } from './single-trade-host';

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

/** Each mode verifies the current invocation before entering its scoped transaction. */
export function bindInboxCandidate(mode: 'list' | 'read' | 'query' | 'result', database: Database, options: InboxConfiguration & {
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly findBindingsForRead: (view: SelectionTransaction, identity: { appId: string; openId: string }) => Promise<unknown>;
  readonly control?: AccountWriteControlStore<SelectionTransaction>;
}) {
  if (mode === 'read' && !options.control) throw new Error('INBOX_WRITE_CONTROL_UNAVAILABLE');
  const ports = createCloudBaseInboxPorts(database, options, options.control);
  return async (input: unknown, context: unknown) => {
    let identity;
    try { identity = readVerifiedInvocationIdentity(options.readVerifiedInvocation(context), expectedWechatAppId, expectedEnvironmentId); }
    catch { return { kind: 'forbidden' } as const; }
    if (!identity) return { kind: 'forbidden' } as const;
    const verified = identity;
    const resolve = async (tx: SelectionTransaction) => {
      const result = await resolveAccountIdentity({ expectedWechatAppId, readVerifiedWechatIdentity: async () => verified,
        findWechatAccountBindings: principal => options.findBindingsForRead(tx, principal) });
      return result.kind === 'resolved' ? result.accountId : null;
    };
    try {
      if (mode === 'list') return await listInbox(input, resolve, ports);
      if (mode === 'result') return await getInboxOriginalResult(input, resolve, ports);
      return await markInboxRead(input, resolve, ports, mode === 'query');
    } catch (error) {
      if (mode === 'read' && typeof error === 'object' && error !== null && 'code' in error
        && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) return { kind: 'unknown' } as const;
      return { kind: 'unavailable' } as const;
    }
  };
}

/** Local route composition. The host must supply a verified per-request identity adapter. */
export function bindNotificationRouterCandidate(database: Database, options: Parameters<typeof bindInboxCandidate>[2]) {
  return createLocalNotificationRouter({
    list: bindInboxCandidate('list', database, options),
    read: bindInboxCandidate('read', database, options),
    result: bindInboxCandidate('result', database, options),
  });
}

/** No platform registration is installed by this local gateway composition. */
export function bindApiGatewayCandidate(database: Database, options: Parameters<typeof bindNotificationRouterCandidate>[1],
  fallback?: GatewayFallback) {
  return createLocalApiGateway(bindNotificationRouterCandidate(database, options), fallback);
}

/** Explicit local composition. The platform host and production registration remain unconfigured. */
export function bindRepairApiGatewayCandidate(database: Database, notifications: Parameters<typeof bindNotificationRouterCandidate>[1], config: {
  readonly getWXContext?: () => unknown;
  readonly publicRepair?: RepairPublicTrustedPorts;
  readonly trialLedger?: TrialLedger;
  readonly collections: Parameters<typeof bindWriteCandidate>[1];
  readonly time: Parameters<typeof bindWriteCandidate>[2];
  readonly sha256: Parameters<typeof bindWriteCandidate>[3];
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly write: WriteOptions; readonly repair: RepairOptions; readonly selection: RuntimeOptions; readonly query: WriteQueryOptions;
}, fallback?: GatewayFallback) {
  const revisions = config.repair.collections.applicationRevisions;
  const selectionCollections = config.selection.repairCollections;
  const mapping = notifications.collections;
  if (!revisions || !selectionCollections || typeof config.readVerifiedInvocation !== 'function' || config.query.idempotencyCollection !== config.collections.idempotency
    || mapping.demands !== config.collections.demands || mapping.applications !== config.collections.applications
    || mapping.idempotency !== config.collections.idempotency || mapping.revisions !== config.repair.collections.revisions
    || mapping.rounds !== config.repair.collections.rounds || mapping.applicationRevisions !== config.repair.collections.applicationRevisions
    || config.repair.withdrawalOutbox !== mapping.outbox
    || selectionCollections.revisions !== mapping.revisions || selectionCollections.rounds !== mapping.rounds
    || selectionCollections.applicationRevisions !== mapping.applicationRevisions) throw new Error('REPAIR_GATEWAY_INVALID_CONFIGURATION');
  const verifiedContexts = new WeakSet<object>();
  const readVerifiedInvocation = (context: unknown) => typeof context === 'object' && context !== null && verifiedContexts.has(context)
    ? context : config.readVerifiedInvocation(context);
  const accounts = createCloudBaseSp09AccountAccess<SelectionTransaction>(sp09IdentityCollections);
  const findBindings = (tx: SelectionTransaction, identity: { appId: string; openId: string }) => accounts.readBinding(tx, identity, true);
  const write = bindWriteCandidate(database, config.collections, config.time, config.sha256,
    { ...config.write, ...accounts.writeControl, readVerifiedInvocation, findWechatAccountBindingsForWrite: findBindings,
      readAccountQualificationForWrite: (tx, id) => accounts.readQualification(tx, id, true) }, config.repair);
  const runReadOnly = createCloudBasePrivateAddressBookTransactionRunner(database);
  const query = { ...config.query, readVerifiedInvocation, findBindingsForRead: findBindings, sha256Utf8Hex: config.sha256, runReadOnly };
  const readWriteResult = createCloudBaseLocalRequestWriteQuery<SelectionTransaction>({ ...query, expectedWechatAppId, expectedEnvironmentId });
  const writeQuery = async (input: unknown, context: unknown) => {
    try { return await readWriteResult(input, context); } catch { return { kind: 'unknown' } as const; }
  };
  const selection = { ...config.selection, readVerifiedInvocation, nowMilliseconds: config.time.nowMilliseconds,
    recovery: { runReadOnly } };
  const select = bindSelectionCandidate('submit', database, selection);
  const selectionQuery = bindSelectionCandidate('query', database, selection);
  const withdrawalResult = createCloudBaseRepairWithdrawalResultQuery({ ...query, expectedWechatAppId, expectedEnvironmentId,
    collections: { idempotency: config.collections.idempotency, applications: config.collections.applications, applicationRevisions: revisions },
    sha256Utf8Hex: config.sha256 });
  const trial = config.publicRepair?.singleTradeTrial && Object.freeze({ ...config.publicRepair.singleTradeTrial });
  if (config.trialLedger && !trial) throw new Error('REPAIR_TRIAL_INVALID_CONFIGURATION');
  const supplement = config.publicRepair?.supplement;
  const host = trial ? singleTradeHost(database, trial, expectedEnvironmentId, config.trialLedger, supplement && {
    admissions: supplement.admissions, commissions: supplement.commissions, idempotency: mapping.idempotency,
    outbox: mapping.outbox, controls: sp09IdentityCollections.controls,
  }) : undefined;
  const lifecycle = config.publicRepair?.lifecycle;
  const verifyJob = lifecycle?.readVerifiedInternalInvocation;
  // Trial handlers below pass only a verified snapshot to the private adapter.
  const trusted = trial && lifecycle ? { ...config.publicRepair, singleTradeTrial: trial,
    lifecycle: { ...lifecycle, readVerifiedInternalInvocation: (snapshot: unknown) => snapshot } } : config.publicRepair;
  const publicRepair = trusted ? createCloudBaseRepairPublicGateway(host?.database ?? database, { collections: config.collections,
    orders: { pageSize: notifications.pageSize, scanLimit: notifications.scanLimit, cursorKey: notifications.cursorKey },
    time: config.time, sha256: config.sha256, repair: config.repair, trusted,
    expectedWechatAppId, expectedEnvironmentId, readVerifiedInvocation }) : undefined;
  const repair = createLocalRepairRouter({ write, writeQuery, select, selectionQuery, withdrawalResult, publicRepair });
  if (host && trial && publicRepair) {
    // Expose only the local trial routes, including when other handlers share this bundle.
    const cloud = async (event: unknown, context: unknown) => {
      if (typeof event === 'object' && event && Object.keys(event).length === 2 && Object.hasOwn(event, 'module')
        && Object.hasOwn(event, 'request') && 'module' in event && 'request' in event) {
        const { module, request } = event;
        const query = module === 'operation' && parseOperationResultQuery(request);
        const command = module === 'fee' && parseRepairFeeRequest(request);
        const denied = { status: 'rejected' } as const;
        if (command && command.operation === 'decide') {
          const snapshot = trialDecisionSnapshot(trial, command, sha256Utf8Hex);
          if (!snapshot) return denied;
          return host.enter(command.requestId, 'A', () => repair.cloud({ module, request: snapshot }, context), denied);
        }
        if (query && query.payload.module === 'fee' && query.payload.originalOperation === 'decide') {
          if (query.objectId !== trial.feeId || query.payload.originalOperationKey !== trial.operationKey) return denied;
          return host.enter(query.requestId, 'R', () => repair.cloud({ module, request: query }, context), denied);
        }
      }
      return { transportError: 'ACCESS_DENIED' } as const;
    };
    const scanRepairSupplement = async (tradeId: unknown, context: unknown) => {
      const denied = { status: 'rejected' } as const;
      if (tradeId !== trial.tradeId || !verifyJob) return denied;
      try {
        const facts = verifyJob(context);
        if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return denied;
        const own = (key: string): unknown => Object.getOwnPropertyDescriptor(facts, key)?.value;
        const job = Object.freeze({ source: own('source'), environmentId: own('environmentId'),
          scope: own('scope'), tradeId: own('tradeId'), requestId: own('requestId') });
        if (job.source !== 'internal-job' || job.environmentId !== expectedEnvironmentId ||
          job.scope !== 'job.formCommission' || job.tradeId !== tradeId) return denied;
        if (host.scanReadOnly && (job.requestId === 'B1' || job.requestId === 'B2')) return host.scanReadOnly(job.requestId);
        return host.enter(job.requestId, 'B', () => publicRepair.scanRepairSupplement(tradeId, job), denied);
      } catch { return denied; }
    };
    return { cloud, scanRepairSupplement, runTrial: host.runTrial, assertTrialCleanup: host.assertTrialCleanup,
      ...(host.lookupScan && { lookupScan: host.lookupScan }) };
  }
  const gateway = createLocalApiGateway(bindNotificationRouterCandidate(database, { ...notifications, nowMilliseconds: config.time.nowMilliseconds,
    control: accounts.writeControl, readVerifiedInvocation,
    findBindingsForRead: query.findBindingsForRead }), fallback, repair, publicRepair?.approveWebCaseCredit);
  const wechat = publicRepair && config.getWXContext && createWechatRepairEntrypoint({
    cloud: gateway.cloud, readWechatSession: publicRepair.readWechatSession, readWechatDetail: publicRepair.readWechatDetail, roster: publicRepair.roster,
  }, { expectedWechatAppId, expectedEnvironmentId, readVerifiedInvocation: config.readVerifiedInvocation,
    getWXContext: config.getWXContext, bindContext: context => verifiedContexts.add(context) });
  return { ...gateway, wechat, readLocalDetail: publicRepair?.readLocalDetail,
    reviewErrandRating: publicRepair?.reviewErrandRating,
    expireTrade: publicRepair?.expireTrade, formErrandCommission: publicRepair?.formErrandCommission,
    issueErrandBill: publicRepair?.issueErrandBill,
    approveErrandCaseCredit: publicRepair?.approveErrandCaseCredit,
    scanRepairSupplement: publicRepair?.scanRepairSupplement, scanDue: publicRepair?.scanDue, readRepairProof: publicRepair?.readRepairProof,
    uploadRepairProof: publicRepair?.uploadRepairProof, checkRepairProof: publicRepair?.checkRepairProof };
}

type WithdrawalNoticeOptions = {
  readonly collections: WithdrawalNoticeCollections;
  readonly nowMilliseconds: () => number;
};

function withdrawalCollections(c: WithdrawalNoticeCollections): WithdrawalNoticeCollections {
  return { demands: c.demands, applications: c.applications, applicationRevisions: c.applicationRevisions,
    revisions: c.revisions, rounds: c.rounds, outbox: c.outbox, notices: c.notices };
}

/** The injected host must verify this invocation and bind its authority to this event. */
export function bindWithdrawalNoticeCandidate(mode: 'consume' | 'query', database: Database, options: WithdrawalNoticeOptions & {
  readonly readVerifiedInternalInvocation: (context: unknown) => unknown;
}) {
  const ports = createCloudBaseWithdrawalNoticePorts(database, withdrawalCollections(options.collections), sha256Utf8Hex, options.nowMilliseconds);
  return async (eventId: unknown, context: unknown) => {
    try {
      const v = options.readVerifiedInternalInvocation(context);
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return { status: 'rejected', code: 'unverified-invocation' } as const;
      const keys = ['source', 'environmentId', 'scope', 'eventId', 'requestId'] as const;
      if (!keys.every(k => Object.hasOwn(v, k))) return { status: 'rejected', code: 'unverified-invocation' } as const;
      const facts = v as Record<string, unknown>;
      const { source, environmentId, scope, eventId: boundId, requestId } = facts;
      if (source !== 'internal-job' || environmentId !== expectedEnvironmentId
        || scope !== 'tx02-withdrawal-notice-' + mode || !isWithdrawalEventId(eventId) || boundId !== eventId
        || typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) {
        return { status: 'rejected', code: 'unverified-invocation' } as const;
      }
    } catch { return { status: 'rejected', code: 'unverified-invocation' } as const; }
    if (!isWithdrawalEventId(eventId)) return { status: 'rejected', code: 'invalid-intent-id' } as const;
    try {
      const state = mode === 'consume' ? await consumeRepairWithdrawalNotice(eventId, ports)
        : await queryRepairWithdrawalNotice(eventId, ports);
      return { status: 'succeeded', state } as const;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown' } as const;
      }
      return { status: 'failed', code: 'notice-unavailable' } as const;
    }
  };
}

/** Exact-key, owner-only, read-only notification projection. */
export function bindWithdrawalNoticeReadCandidate(database: Database, options: WithdrawalNoticeOptions & {
  readonly readVerifiedInvocation: (context: unknown) => unknown;
  readonly findBindingsForRead: (view: SelectionTransaction, identity: { appId: string; openId: string }) => Promise<unknown>;
}) {
  const ports = createCloudBaseWithdrawalNoticePorts(database, withdrawalCollections(options.collections), sha256Utf8Hex, options.nowMilliseconds);
  return async (id: unknown, context: unknown) => {
    let identity;
    try { identity = readVerifiedInvocationIdentity(options.readVerifiedInvocation(context), expectedWechatAppId, expectedEnvironmentId); }
    catch { return { status: 'rejected', code: 'unverified-invocation' } as const; }
    if (!identity) return { status: 'rejected', code: 'unverified-invocation' } as const;
    if (!isWithdrawalNoticeId(id)) return { status: 'rejected', code: 'invalid-notice-id' } as const;
    const verified = identity;
    try {
      return await ports.runReadOnly(async tx => {
        const account = await resolveAccountIdentity({ expectedWechatAppId,
          readVerifiedWechatIdentity: async () => verified,
          findWechatAccountBindings: principal => options.findBindingsForRead(tx, principal) });
        if (account.kind !== 'resolved') return { status: 'rejected', code: 'forbidden' } as const;
        const notice = await readOwnRepairWithdrawalNotice(tx, id, account.accountId, ports);
        return notice ? { status: 'succeeded', notice } as const : { status: 'rejected', code: 'forbidden' } as const;
      });
    } catch { return { status: 'failed', code: 'notice-unavailable' } as const; }
  };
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
  readonly collections?: Pick<InboxConfiguration['collections'], 'idempotency'>;
}) {
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  return async (intentId: unknown, runtimeContext: unknown) => {
    let repairReceipts: string | undefined;
    try {
      const invocation = options.readVerifiedInternalInvocation(runtimeContext);
      if (typeof invocation !== 'object' || invocation === null || Array.isArray(invocation)
        || !Object.hasOwn(invocation, 'environmentId') || !('environmentId' in invocation) || invocation.environmentId !== expectedEnvironmentId
        || !Object.hasOwn(invocation, 'scope') || !('scope' in invocation) || invocation.scope !== 'tx02-notice-consume') {
        return { status: 'rejected', code: 'unverified-invocation' } as const;
      }
      const collection = options.collections?.idempotency;
      if (Object.getOwnPropertyDescriptor(invocation, 'source')?.value === 'internal-job'
        && Object.getOwnPropertyDescriptor(invocation, 'intentId')?.value === intentId && typeof collection === 'string'
        && collection.length > 0 && collection.trim() === collection) repairReceipts = collection;
    } catch {
      return { status: 'rejected', code: 'unverified-invocation' } as const;
    }
    if (typeof intentId !== 'string' || !/^sel_outbox_[a-f0-9]{64}$/.test(intentId)) {
      return { status: 'rejected', code: 'invalid-intent-id' } as const;
    }
    try {
      return await runAtomic((tx) => deliverLocalSelectionNotice(tx, intentId, options.nowMilliseconds(), repairReceipts));
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown' } as const;
      }
      return { status: 'failed', code: 'notice-unavailable' } as const;
    }
  };
}
