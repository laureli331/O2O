import { parseRepairPublicCommand } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { CURRENT_COMMISSION_POLICY } from '../contracts/commission-policy';
import { isCnyFen } from '../contracts/money';
import { parsePrivateAddressBookEntryDraft } from '../contracts/private-address-book';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { matchesRepairApplicationRevision, errandRoundId, repairApplicationRevisionId, type RepairApplicationVersionPorts } from './repair-application-version';
import { policyMatches, publicValue, rejectRepairPublic, type RepairPublicGatewayPorts } from './repair-public-gateway';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';

type Ports<T> = Pick<RepairPublicGatewayPorts<T>, 'runAtomic' | 'resolveAccount' | 'readDemand' | 'readRound' |
  'readApplication' | 'readApplicationRevision' | 'readReceipt' | 'createReceipt' | 'policy' | 'profile' |
  'readContactVersion' | 'readDemandPrivate' | 'select' | 'createTerms' | 'readTerms' | 'readTrade' | 'sha256' | 'nowMilliseconds'>
  & AccountWriteControlStore<T> & {
    readonly applications: RepairApplicationVersionPorts<T>;
    readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
    readonly createPrivate: (tx: T, id: string, row: object) => Promise<void>;
    readonly readQualification: (tx: T, account: string) => Promise<unknown>;
    readonly applicantContext: (tx: T, account: string) => Promise<unknown>;
  };

function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function identity(account: string, objectId: string, operation: string, key: string, sha: IdempotencySha256Utf8Hex) {
  const result = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, objectId]), operation: 'public.' + operation, operationKey: key }, sha);
  if (!result.ok) throw Error('ERRAND_RECEIPT_INVALID');
  return result.documentId;
}

/** Handles only errand rounds/applications. Undefined lets the existing repair handler continue. */
export function createErrandRosterCommands<T>(p: Ports<T>) {
  async function submit(input: unknown) {
    const c = parseRepairPublicCommand(input);
    if (!c || (c.operation !== 'application.ackPolicy' && c.operation !== 'trade.selectApplicant')) return undefined;
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      if (!account) return rejectRepairPublic(c.requestId, 'unauthenticated', 'ACCESS_DENIED');
      const round = c.operation === 'trade.selectApplicant' ? await p.readRound(tx, c.objectId) : null;
      const main = c.operation === 'application.ackPolicy' ? await p.readApplication(tx, c.objectId) : null;
      const demandId = record(round) ? round.demandId : record(main) ? main.objectId : null;
      if (!id(demandId)) return undefined;
      const demand = await p.readDemand(tx, demandId);
      if (!record(demand) || demand.kind !== 'errand') return undefined;
      const key = identity(account, c.objectId, c.operation, c.operationKey, p.sha256);
      const digest = p.sha256(JSON.stringify([c.operation, c.objectId, c.expectedVersion, c.payload]));
      const prior = await p.readReceipt(tx, key);
      if (prior !== null) {
        const projection = record(prior) ? publicValue(c.operation, prior.value) : null;
        if (!record(prior) || prior.accountId !== account || prior.objectId !== c.objectId || prior.operation !== c.operation
          || !id(prior.requestId) || !projection || !await receiptVisible(tx, p, account, c.objectId, c.operation, projection))
          return rejectRepairPublic(c.requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
        if (prior.digest !== digest) return rejectRepairPublic(c.requestId, 'business-rejected', 'OPERATION_KEY_CONFLICT');
        return { status: 'succeeded', requestId: prior.requestId, value: projection } as const;
      }
      const now = p.nowMilliseconds();
      if (!positive(now) || demand.status !== 'open' || demand.errandApplicationKeyVersion !== 1 || demand.activeRevisionId !== demandId
        || !positive(demand.round) || demand.currentRoundId !== errandRoundId(demandId, demand.round, p.sha256)
        || !positive(demand.version) || !positive(demand.timeVersion) || !isCnyFen(demand.serviceFeeFen)
        || !positive(demand.serviceStartsAtEpochMs) || demand.serviceStartsAtEpochMs <= now
        || !positive(demand.serviceExpiresAtEpochMs) || !Array.isArray(demand.applicationIds)
        || !demand.applicationIds.includes(c.operation === 'application.ackPolicy' ? c.objectId : c.payload.applicationId)) {
        return rejectRepairPublic(c.requestId, 'version-conflict', 'DEMAND_STALE');
      }
      let value: unknown;
      if (c.operation === 'application.ackPolicy') {
        if (!record(main) || main._id !== c.objectId || main.applicantAccountId !== account) return rejectRepairPublic(c.requestId, 'forbidden', 'ACCESS_DENIED');
        if (main.status !== 'active' || main.roundId !== demand.currentRoundId || main.version !== c.expectedVersion
          || main.activeRevisionId !== c.payload.applicationRevisionId || main.acceptedDemandVersion !== demand.version
          || main.acceptedTimeVersion !== demand.timeVersion || main.acceptedServiceFeeFen !== demand.serviceFeeFen
          || !positive(main.version) || !id(main.activeRevisionId)) return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const rev = await p.readApplicationRevision(tx, main.activeRevisionId);
        if (!matchesRepairApplicationRevision(main, rev, p.sha256) || rev.action === 'withdraw' || rev.priceVersion !== demand.version)
          return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const policy = await p.policy(tx, account, c.payload.policyId);
        if (!policyMatches(policy, account, c.payload.policyId, now, 'errand')) return rejectRepairPublic(c.requestId, 'business-rejected', 'POLICY_UNCONFIRMED');
        if (rev.acknowledgedPolicyId === c.payload.policyId && rev.policyRevision === policy.revision)
          return rejectRepairPublic(c.requestId, 'business-rejected', 'APPLICATION_LOCKED');
        const context = await p.applicantContext(tx, account);
        const profile = record(context) && context.accountId === account && id(context.profileId) ? await p.profile(tx, account, context.profileId) : null;
        if (!record(context) || !id(context.profileId) || !record(profile) || profile._id !== context.profileId
          || profile.accountId !== account || profile.kind !== 'errand' || profile.active !== true
          || !evaluateAccountQualification(account, await p.readQualification(tx, account)).qualified) return rejectRepairPublic(c.requestId, 'forbidden', 'PROFILE_NOT_VISIBLE');
        const source = await p.readPrivate(tx, main.activeRevisionId);
        if (!record(source) || source._id !== main.activeRevisionId || source.revisionId !== main.activeRevisionId
          || source.applicationId !== c.objectId || source.accountId !== account || source.version !== 1
          || source.acceptedServiceFeeFen !== demand.serviceFeeFen || !record(source.advanceTerms))
          return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const version = main.version + 1;
        const revisionId = repairApplicationRevisionId(c.objectId, version, p.sha256);
        await claimAccountWriteControl(tx, account, p);
        await p.applications.createRevision(tx, revisionId, { _id: revisionId, applicationId: c.objectId, revision: version,
          version: 1, action: 'ackPolicy', previousRevisionId: main.activeRevisionId, rankAt: main.rankAt,
          demandRevisionId: demandId, timeVersion: demand.timeVersion, priceVersion: demand.version,
          createdAt: now, updatedAt: now, profileId: context.profileId, acknowledgedPolicyId: c.payload.policyId,
          policyRevision: policy.revision, policyAcknowledgedBy: account, policyAcknowledgedAt: now });
        await p.createPrivate(tx, revisionId, { ...source, _id: revisionId, revisionId, createdAt: now, updatedAt: now });
        await p.applications.updateApplication(tx, c.objectId, { version, activeRevisionId: revisionId, updatedAt: now });
        value = { policyId: c.payload.policyId, acknowledgedAt: now, version };
      } else {
        const q = c.payload;
        if (demand.ownerAccountId !== account) return rejectRepairPublic(c.requestId, 'forbidden', 'ACCESS_DENIED');
        if (!record(round) || round._id !== c.objectId || round.demandId !== demandId || round.revisionId !== demandId || round.roundNo !== demand.round
          || round.state !== 'open' || round.version !== c.expectedVersion || q.demandVersion !== demand.version
          || q.timeVersion !== demand.timeVersion || q.priceVersion !== demand.version) return rejectRepairPublic(c.requestId, 'version-conflict', 'ROUND_STALE');
        if (demand.categoryId !== undefined || (typeof demand.round === 'number' && demand.round > 1)) {
          const privateId = demand.round === 1 ? demandId : demand.privateRevisionId;
          if (!id(privateId) || (demand.round === 1 ? demand.privateRevisionId !== undefined && demand.privateRevisionId !== demandId
            : privateId !== demand.currentRoundId)) return rejectRepairPublic(c.requestId, 'version-conflict', 'DEMAND_STALE');
          const source = await p.readDemandPrivate(tx, privateId);
          if (!record(source) || source._id !== privateId || (privateId !== demandId && source.roundId !== demand.currentRoundId)
            || source.accountId !== account || !Array.isArray(source.attachmentAssetIds)
            || source.attachmentAssetIds.length !== 0 || !parsePrivateAddressBookEntryDraft(source.destination).ok
            || (demand.taskType === '代买日用品/菜/饭' ? source.pickup !== undefined || !id(source.purchaseDescription)
              || !isCnyFen(source.goodsEstimateFen) || source.goodsEstimateFen <= 0
              : !parsePrivateAddressBookEntryDraft(source.pickup).ok))
            return rejectRepairPublic(c.requestId, 'version-conflict', 'DEMAND_STALE');
        }
        const application = await p.readApplication(tx, q.applicationId);
        const rev = await p.readApplicationRevision(tx, q.applicationRevisionId);
        if (!record(application) || application.roundId !== c.objectId || application.objectId !== demandId
          || application.status !== 'active' || application.version !== q.applicationVersion || application.activeRevisionId !== q.applicationRevisionId
          || !id(application.applicantAccountId) || !matchesRepairApplicationRevision(application, rev, p.sha256)
          || rev.acknowledgedPolicyId !== q.policyId || rev.policyAcknowledgedBy !== application.applicantAccountId
          || !positive(rev.policyAcknowledgedAt) || rev.policyAcknowledgedAt > now)
          return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const policy = await p.policy(tx, application.applicantAccountId, q.policyId);
        if (!policyMatches(policy, application.applicantAccountId, q.policyId, now, 'errand') || rev.policyRevision !== policy.revision)
          return rejectRepairPublic(c.requestId, 'business-rejected', 'POLICY_UNCONFIRMED');
        const context = await p.applicantContext(tx, application.applicantAccountId);
        const profile = record(context) && context.accountId === application.applicantAccountId && id(context.profileId)
          ? await p.profile(tx, application.applicantAccountId, context.profileId) : null;
        if (!record(context) || context.profileId !== rev.profileId || !record(profile) || profile._id !== rev.profileId
          || profile.accountId !== application.applicantAccountId || profile.kind !== 'errand' || profile.active !== true
          || !evaluateAccountQualification(application.applicantAccountId, await p.readQualification(tx, application.applicantAccountId)).qualified)
          return rejectRepairPublic(c.requestId, 'forbidden', 'PROFILE_NOT_VISIBLE');
        const publisherContactVersion = await p.readContactVersion(tx, account);
        const applicantContactVersion = await p.readContactVersion(tx, application.applicantAccountId);
        const versionOf = (row: unknown, actor: string) => record(row) && row.accountId === actor && row.active === true
          && row.phoneVerification === 'verified' && positive(row.contactVersion) ? row.contactVersion : null;
        const pv = versionOf(publisherContactVersion, account), av = versionOf(applicantContactVersion, application.applicantAccountId);
        if (!pv || !av) return rejectRepairPublic(c.requestId, 'business-rejected', 'CONTACT_UNCONFIRMED');
        if (!id(application.activeRevisionId)) return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const source = await p.readPrivate(tx, application.activeRevisionId);
        if (!record(source) || source._id !== application.activeRevisionId || source.revisionId !== application.activeRevisionId
          || source.applicationId !== q.applicationId || source.accountId !== application.applicantAccountId || source.version !== 1
          || source.acceptedServiceFeeFen !== demand.serviceFeeFen || !record(source.advanceTerms)
          || typeof source.advanceTerms.willingToAdvance !== 'boolean'
          || (source.advanceTerms.willingToAdvance ? !isCnyFen(source.advanceTerms.advanceLimitFen) || source.advanceTerms.advanceLimitFen <= 0
            : source.advanceTerms.advanceLimitFen !== null)) return rejectRepairPublic(c.requestId, 'version-conflict', 'APPLICATION_STALE');
        const result = await p.select(tx, account, { protocolVersion: 1, requestId: c.requestId, objectId: demandId,
          operation: 'request.select', operationKey: key, expectedVersion: demand.version, payload: { applicationId: q.applicationId,
            applicationVersion: q.applicationVersion, applicationRevisionId: q.applicationRevisionId, acceptedTimeVersion: q.timeVersion } },
        { publisherContactVersion: pv, applicantContactVersion: av });
        if (!record(result) || result.kind !== 'selected' || !id(result.transactionId) || !positive(result.confirmedAt))
          throw Error('ERRAND_SELECTION_UNCONFIRMED');
        const terms = await p.createTerms(tx, { tradeId: result.transactionId, demandId, demandRevisionId: demandId,
          policyId: q.policyId, startAt: demand.serviceStartsAtEpochMs, dueAt: demand.serviceExpiresAtEpochMs,
          content: typeof demand.description === 'string' ? demand.description : '', rateBps: CURRENT_COMMISSION_POLICY.terms.errand.rateBasisPoints,
          capFen: null, policyAcknowledgedBy: application.applicantAccountId, policyAcknowledgedAt: rev.policyAcknowledgedAt,
          serviceFeeFen: demand.serviceFeeFen, advanceAllowed: source.advanceTerms.willingToAdvance,
          advanceLimitFen: source.advanceTerms.advanceLimitFen as number | null }, result.confirmedAt);
        if (!record(terms) || !id(terms._id) || terms.tradeId !== result.transactionId || terms.rateBps !== 300
          || terms.dueAt !== demand.serviceExpiresAtEpochMs || terms.version !== 1 || terms.revision !== 1
          || terms.serviceFeeFen !== demand.serviceFeeFen || terms.advanceAllowed !== source.advanceTerms.willingToAdvance
          || terms.advanceLimitFen !== source.advanceTerms.advanceLimitFen) throw Error('ERRAND_TERMS_UNCONFIRMED');
        const stored = await p.readTerms(tx, terms._id);
        const trade = await p.readTrade(tx, result.transactionId);
        if (!record(stored) || stored._id !== terms._id || stored.tradeId !== result.transactionId || stored.policyId !== q.policyId
          || stored.demandId !== demandId || stored.rateBps !== terms.rateBps || stored.dueAt !== terms.dueAt
          || stored.startAt !== demand.serviceStartsAtEpochMs || stored.demandRevisionId !== demandId || stored.capFen !== null
          || stored.serviceFeeFen !== demand.serviceFeeFen || stored.advanceAllowed !== source.advanceTerms.willingToAdvance
          || stored.advanceLimitFen !== source.advanceTerms.advanceLimitFen || stored.policyAcknowledgedBy !== application.applicantAccountId
          || stored.policyAcknowledgedAt !== rev.policyAcknowledgedAt
          || !record(trade) || trade._id !== result.transactionId || !positive(trade.version)
          || trade.publisherAccountId !== account || trade.applicantAccountId !== application.applicantAccountId
          || !record(trade.commissionTerms) || trade.commissionTerms.rateBasisPoints !== terms.rateBps
          || trade.commissionTerms.capFen !== null || trade.applicationRevisionId !== q.applicationRevisionId)
          throw Error('ERRAND_TRADE_UNCONFIRMED');
        value = { tradeId: result.transactionId, version: trade.version, termsId: terms._id, dueAt: terms.dueAt, rateBps: terms.rateBps };
      }
      const projection = publicValue(c.operation, value);
      if (!projection) throw Error('ERRAND_RESULT_INVALID');
      await p.createReceipt(tx, key, { accountId: account, objectId: c.objectId, operation: c.operation,
        requestId: c.requestId, digest, value: projection });
      return { status: 'succeeded', requestId: c.requestId, value: projection } as const;
    });
  }
  async function query(input: unknown) {
    const q = parseOperationResultQuery(input);
    if (!q || !((q.payload.module === 'application' && q.payload.originalOperation === 'ackPolicy')
      || (q.payload.module === 'trade' && q.payload.originalOperation === 'selectApplicant'))) return undefined;
    const operation = q.payload.module === 'application' ? 'application.ackPolicy' : 'trade.selectApplicant';
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      if (!account) return rejectRepairPublic(q.requestId, 'unauthenticated', 'ACCESS_DENIED');
      const row = await p.readReceipt(tx, identity(account, q.objectId, operation, q.payload.originalOperationKey, p.sha256));
      if (row === null) return undefined;
      const projection = record(row) ? publicValue(operation, row.value) : null;
      if (!record(row) || row.accountId !== account || row.objectId !== q.objectId || row.operation !== operation
        || !id(row.requestId) || !projection || !await receiptVisible(tx, p, account, q.objectId, operation, projection))
        return rejectRepairPublic(q.requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
      return { status: 'succeeded', requestId: q.requestId, value: { original: { status: 'succeeded', requestId: row.requestId, value: projection } } } as const;
    });
  }
  return { submit, query };
}

async function receiptVisible<T>(tx: T, p: Ports<T>, account: string, objectId: string, operation: string, value: Readonly<Record<string, string | number>>) {
  if (operation === 'application.ackPolicy') {
    const main = await p.readApplication(tx, objectId);
    const revision = typeof value.version === 'number' ? await p.readApplicationRevision(tx, repairApplicationRevisionId(objectId, value.version, p.sha256)) : null;
    return record(main) && main._id === objectId && main.applicantAccountId === account
      && record(revision) && revision.applicationId === objectId && revision.action === 'ackPolicy'
      && revision.acknowledgedPolicyId === value.policyId && revision.policyAcknowledgedBy === account
      && revision.policyAcknowledgedAt === value.acknowledgedAt;
  }
  const trade = typeof value.tradeId === 'string' ? await p.readTrade(tx, value.tradeId) : null;
  const terms = typeof value.termsId === 'string' ? await p.readTerms(tx, value.termsId) : null;
  return record(trade) && trade._id === value.tradeId && trade.publisherAccountId === account && trade.roundId === objectId
    && (trade.initialTermsId ?? trade.termsId) === value.termsId && record(terms) && terms._id === value.termsId
    && terms.tradeId === value.tradeId && terms.dueAt === value.dueAt && terms.rateBps === value.rateBps;
}
