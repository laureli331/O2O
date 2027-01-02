import { buildErrandPublication, parseErrandPublicPublication, type ErrandPublicPublication } from '../contracts/errand-public-command';
import { parseRepairPublicCommand } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { formatCnyFen, isCnyFen } from '../contracts/money';
import { parseErrandAdvanceTerms } from '../contracts/errand-advance-terms';
import { errandApplicationId, matchesRepairApplicationRevision } from './repair-application-version';
import { policyMatches, publicValue, rejectRepairPublic, type RepairPublicGatewayPorts } from './repair-public-gateway';
import type { AccountWriteControlStore } from './claim-account-write-control';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';

export type ErrandCatalogResolver<T> = (tx: T, account: string, publication: ErrandPublicPublication) => Promise<unknown>;
type Ports<T> = Pick<RepairPublicGatewayPorts<T>, 'runAtomic' | 'resolveAccount' | 'readDemand' | 'readRound' | 'readApplication'
  | 'readApplicationRevision' | 'readReceipt' | 'createReceipt' | 'profile' | 'policy' | 'sha256' | 'nowMilliseconds'>
  & AccountWriteControlStore<T> & {
    readonly catalog: ErrandCatalogResolver<T>;
    readonly write: (tx: T, account: string, command: unknown, evidence: ErrandPublicPublication | {
      profileId: string; acknowledgedPolicyId?: string; policyRevision?: number; policyAcknowledgedBy?: string; policyAcknowledgedAt?: number;
    }) => Promise<unknown>;
  };
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function hash(sha: IdempotencySha256Utf8Hex, value: unknown) {
  const h = sha(JSON.stringify(value));
  if (!/^[a-f0-9]{64}$/.test(h)) throw Error('ERRAND_PUBLIC_DIGEST_INVALID');
  return h;
}
function receiptKey(account: string, objectId: string, operation: string, operationKey: string, sha: IdempotencySha256Utf8Hex) {
  const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, objectId]), operation: 'public.' + operation, operationKey }, sha);
  if (!key.ok) throw Error('ERRAND_PUBLIC_KEY_INVALID');
  return key.documentId;
}

/** Public F04 publication and application share the TX02 transaction and receipt. */
export function createErrandPublicEntry<T>(p: Ports<T>) {
  async function visible(tx: T, account: string, objectId: string, operation: string, value: Readonly<Record<string, string | number>>) {
    if (operation === 'demand.publish') {
      const demand = await p.readDemand(tx, String(value.demandId));
      const round = await p.readRound(tx, String(value.roundId));
      return objectId === 'me' && record(demand) && demand._id === value.demandId && demand.kind === 'errand'
        && demand.ownerAccountId === account && record(round) && round._id === value.roundId
        && round.demandId === value.demandId && round.revisionId === value.revisionId && value.revisionId === value.demandId;
    }
    if (operation === 'application.submit') {
      const app = await p.readApplication(tx, String(value.applicationId));
      const rev = await p.readApplicationRevision(tx, String(value.applicationRevisionId));
      return record(app) && app._id === value.applicationId && app.applicantAccountId === account && app.roundId === objectId
        && record(rev) && rev._id === value.applicationRevisionId && rev.applicationId === value.applicationId
        && rev.revision === value.version && rev.createdAt === value.rankAt && (rev.action === 'submit' || rev.action === 'reapply');
    }
    return false;
  }
  async function submit(input: unknown) {
    const publication = parseErrandPublicPublication(input);
    const c = parseRepairPublicCommand(input);
    if (!publication && (!c || c.operation !== 'application.submit')) return undefined;
    const operation = publication ? 'demand.publish' : 'application.submit';
    const requestId = publication?.requestId ?? c!.requestId;
    const objectId = publication ? 'me' : c!.objectId;
    const operationKey = publication?.operationKey ?? c!.operationKey;
    const digest = publication ? hash(p.sha256, [operation, objectId, publication.communityId, publication.categoryId,
      publication.form, publication.purchaseDetail, publication.estimatedGoodsYuan, publication.addresses])
      : c?.operation === 'application.submit' ? hash(p.sha256, [operation, objectId, c.expectedVersion, c.payload]) : '';
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      if (!account) return rejectRepairPublic(requestId, 'unauthenticated', 'ACCESS_DENIED');
      if (!publication) {
        const round = await p.readRound(tx, objectId);
        const demand = record(round) && id(round.demandId) ? await p.readDemand(tx, round.demandId) : null;
        if (!record(demand) || demand.kind !== 'errand') return undefined;
      }
      const key = receiptKey(account, objectId, operation, operationKey, p.sha256);
      const prior = await p.readReceipt(tx, key);
      if (prior !== null) {
        const value = record(prior) ? publicValue(operation, prior.value) : null;
        if (!record(prior) || prior.accountId !== account || prior.objectId !== objectId || prior.operation !== operation
          || !id(prior.requestId) || !value || !await visible(tx, account, objectId, operation, value))
          return rejectRepairPublic(requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
        if (prior.digest !== digest) return rejectRepairPublic(requestId, 'business-rejected', 'OPERATION_KEY_CONFLICT');
        return { status: 'succeeded', requestId: prior.requestId, value } as const;
      }
      const internalKey = hash(p.sha256, ['o2o.errand.public-command.v1', account, operation, objectId, operationKey]);
      let value: Readonly<Record<string, string | number>>;
      if (publication) {
        const catalog = await p.catalog(tx, account, publication);
        if (!record(catalog) || catalog.communityId !== publication.communityId || catalog.categoryId !== publication.categoryId
          || !id(catalog.communityName) || !id(catalog.taskType) || catalog.contentApproved !== true
          || catalog.addressesVerified !== true) return rejectRepairPublic(requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
        const demandId = 'errand_demand_v1_' + hash(p.sha256, ['o2o.errand.public-demand.v1', account, operationKey]);
        const command = buildErrandPublication(publication, demandId, internalKey, catalog.communityName, catalog.taskType);
        if (!command.ok) return rejectRepairPublic(requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
        const result = await p.write(tx, account, command.value.command, publication);
        if (!record(result) || result.kind !== 'publication' || result.resultId !== demandId) throw Error('ERRAND_PUBLICATION_UNCONFIRMED');
        const demand = await p.readDemand(tx, demandId);
        if (!record(demand) || demand.kind !== 'errand' || demand.ownerAccountId !== account || !positive(demand.version)
          || demand.activeRevisionId !== demandId || !id(demand.currentRoundId)) throw Error('ERRAND_PUBLICATION_UNCONFIRMED');
        const round = await p.readRound(tx, demand.currentRoundId);
        if (!record(round) || round.demandId !== demandId || round.revisionId !== demandId || !positive(round.version)) throw Error('ERRAND_ROUND_UNCONFIRMED');
        value = { demandId, version: demand.version, revisionId: demandId, roundId: demand.currentRoundId, roundVersion: round.version, state: 'open' };
      } else {
        if (!c || c.operation !== 'application.submit') throw Error('ERRAND_COMMAND_INVALID');
        const round = await p.readRound(tx, c.objectId);
        const demand = record(round) && id(round.demandId) ? await p.readDemand(tx, round.demandId) : null;
        const q = c.payload;
        if (!record(round) || !record(demand) || demand.kind !== 'errand' || demand.ownerAccountId === account
          || demand.currentRoundId !== c.objectId || round._id !== c.objectId || round.state !== 'open' || round.version !== c.expectedVersion
          || round.revisionId !== q.revisionId || demand.activeRevisionId !== q.revisionId || demand.version !== q.priceVersion
          || demand.timeVersion !== q.timeVersion || !positive(demand.version) || !positive(demand.serviceStartsAtEpochMs)
          || demand.serviceStartsAtEpochMs <= p.nowMilliseconds()) return rejectRepairPublic(requestId, 'version-conflict', 'APPLICATION_STALE');
        const advance = parseErrandAdvanceTerms({ willingToAdvance: q.terms.willingToAdvance,
          ...(q.terms.advanceLimitYuan === undefined ? {} : { advanceLimitYuan: q.terms.advanceLimitYuan }) });
        if (!isCnyFen(demand.serviceFeeFen) || demand.serviceFeeFen <= 0 || q.terms.estimateYuan !== undefined
          || (!q.terms.willingToAdvance && q.terms.advanceLimitYuan !== undefined) || !advance.ok)
          return rejectRepairPublic(requestId, 'business-rejected', 'APPLICATION_TERMS_INVALID');
        const existing = await p.readApplication(tx, errandApplicationId(c.objectId, account, p.sha256));
        if (record(existing) && existing.status !== 'withdrawn') return rejectRepairPublic(requestId, 'business-rejected', 'APPLICATION_EXISTS');
        const profile = await p.profile(tx, account, q.profileId);
        if (!record(profile) || profile._id !== q.profileId || profile.accountId !== account || profile.kind !== 'errand' || profile.active !== true)
          return rejectRepairPublic(requestId, 'forbidden', 'PROFILE_NOT_VISIBLE');
        let policyRevision: number | undefined;
        if (q.acknowledged) {
          const policy = await p.policy(tx, account, String(q.policyId));
          if (!q.policyId || !policyMatches(policy, account, q.policyId, p.nowMilliseconds(), 'errand')) return rejectRepairPublic(requestId, 'business-rejected', 'POLICY_UNCONFIRMED');
          policyRevision = policy.revision;
        }
        const now = p.nowMilliseconds();
        if (!positive(now)) throw Error('ERRAND_CLOCK_INVALID');
        const result = await p.write(tx, account, { protocolVersion: 1, requestId, objectId: round.demandId,
          operation: 'errand.apply', operationKey: internalKey, expectedVersion: demand.version,
          payload: { acceptedTimeVersion: q.timeVersion, acceptedServiceFeeYuan: formatCnyFen(demand.serviceFeeFen),
            ...(q.terms.note === undefined ? {} : { explanation: q.terms.note }), advanceTerms: {
              willingToAdvance: advance.value.willingToAdvance, ...(advance.value.willingToAdvance ? { advanceLimitYuan: q.terms.advanceLimitYuan } : {}) } } },
        { profileId: q.profileId, ...(q.acknowledged && q.policyId ? { acknowledgedPolicyId: q.policyId,
          policyRevision, policyAcknowledgedBy: account, policyAcknowledgedAt: now } : {}) });
        if (!record(result) || result.kind !== 'application' || !id(result.resultId)) throw Error('ERRAND_APPLICATION_UNCONFIRMED');
        const app = await p.readApplication(tx, result.resultId);
        const rev = record(app) && id(app.activeRevisionId) ? await p.readApplicationRevision(tx, app.activeRevisionId) : null;
        if (!record(app) || app.applicantAccountId !== account || app.roundId !== c.objectId || !positive(app.version)
          || !id(app.activeRevisionId) || !positive(app.rankAt) || !matchesRepairApplicationRevision(app, rev, p.sha256)
          || rev.profileId !== q.profileId) throw Error('ERRAND_APPLICATION_UNCONFIRMED');
        value = { applicationId: result.resultId, version: app.version, applicationRevisionId: app.activeRevisionId, rankAt: app.rankAt, state: 'active' };
      }
      const projection = publicValue(operation, value);
      if (!projection) throw Error('ERRAND_PUBLIC_RESULT_INVALID');
      await p.createReceipt(tx, key, { _id: key, accountId: account, objectId, operation, requestId, digest, value: projection });
      return { status: 'succeeded', requestId, value: projection } as const;
    });
  }
  async function query(input: unknown) {
    const q = parseOperationResultQuery(input);
    const operation = q?.payload.module === 'demand' && q.payload.originalOperation === 'publish' ? 'demand.publish'
      : q?.payload.module === 'application' && q.payload.originalOperation === 'submit' ? 'application.submit' : null;
    if (!q || !operation) return undefined;
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      if (!account) return rejectRepairPublic(q.requestId, 'unauthenticated', 'ACCESS_DENIED');
      const key = receiptKey(account, q.objectId, operation, q.payload.originalOperationKey, p.sha256);
      const prior = await p.readReceipt(tx, key);
      if (prior === null) return undefined;
      const value = record(prior) ? publicValue(operation, prior.value) : null;
      if (!record(prior) || prior.accountId !== account || prior.objectId !== q.objectId || prior.operation !== operation
        || !id(prior.requestId) || !value || !await visible(tx, account, q.objectId, operation, value)) return undefined;
      return { status: 'succeeded', requestId: q.requestId, value: { original: { status: 'succeeded', requestId: prior.requestId, value } } } as const;
    });
  }
  return { submit, query };
}
