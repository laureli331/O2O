import { parseRepairPublicCommand, type RepairPublicCommand, type RepairPublicForm } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { CURRENT_COMMISSION_POLICY } from '../contracts/commission-policy';
import type { CommandResult, CommandErrorCategory } from '../contracts/result';
import type { PrivateAddressBookTaskSnapshot } from '../contracts/private-address-book';
import { prepareRepairAuthorization, readRepairTradeContact, type RepairAuthorization, type RepairContactPorts } from './repair-trade-contact';
import type { parseRepairContactQuery } from '../contracts/repair-public-command';
import { repairApplicationRevisionId, matchesRepairApplicationRevision } from './repair-application-version';

type PublicResult = Readonly<Record<string, string | number>>;
export interface RepairPublicGatewayPorts<T> extends RepairContactPorts<T> {
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly nowMilliseconds: () => number;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly readDemand: (tx: T, id: string) => Promise<unknown>;
  readonly readRound: (tx: T, id: string) => Promise<unknown>;
  readonly readRevision: (tx: T, id: string) => Promise<unknown>;
  readonly readApplication: (tx: T, id: string) => Promise<unknown>;
  readonly readApplicationRevision: (tx: T, id: string) => Promise<unknown>;
  readonly updateApplication: (tx: T, accountId: string, command: Extract<RepairPublicCommand, { operation: 'application.update' | 'application.ackPolicy' }>) =>
    Promise<PublicResult | 'ACCESS_DENIED' | 'APPLICATION_LOCKED' | 'APPLICATION_STALE' | 'POLICY_CHANGED'>;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readTerms: (tx: T, id: string) => Promise<unknown>;
  /** For an address, the catalog must attest communityNameUnique=true in the applicable service area. */
  readonly catalog: (tx: T, accountId: string, form: RepairPublicForm) => Promise<unknown>;
  readonly profile: (tx: T, accountId: string, profileId: string) => Promise<unknown>;
  readonly policy: (tx: T, accountId: string, policyId: string) => Promise<unknown>;
  readonly write: (tx: T, accountId: string, command: unknown, evidence?: { serviceAddress: PrivateAddressBookTaskSnapshot }
    | { profileId: string; acknowledgedPolicyId?: string; policyRevision?: number; policyAcknowledgedBy?: string; policyAcknowledgedAt?: number }) => Promise<unknown>;
  readonly select: (tx: T, accountId: string, command: unknown, authorization: RepairAuthorization) => Promise<unknown>;
  /** Create the real terms record in the same transaction and return its trusted projection. */
  readonly createTerms: (tx: T, input: { tradeId: string; demandId: string; demandRevisionId: string; policyId: string;
    initialSourceId?: string; startAt: number; dueAt: number; content: string; rateBps: number; capFen: number | null; policyAcknowledgedBy: string; policyAcknowledgedAt: number;
    serviceFeeFen?: number; advanceAllowed?: boolean; advanceLimitFen?: number | null }, confirmedAt: number) => Promise<unknown>;
}

function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function ver(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
export function rejectRepairPublic(requestId: string, category: CommandErrorCategory, code: string): CommandResult<never> {
  return { status: 'rejected', requestId, error: { category, code, requestId } };
}
const reject = rejectRepairPublic;
function hash(value: string, sha: IdempotencySha256Utf8Hex) {
  const result = sha(value); if (!/^[a-f0-9]{64}$/.test(result)) throw new Error('REPAIR_INVALID_DIGEST'); return result;
}
function receiptKey(accountId: string, objectId: string, operation: string, operationKey: string, sha: IdempotencySha256Utf8Hex) {
  const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([accountId, objectId]), operation: 'public.' + operation, operationKey }, sha);
  if (!key.ok) throw new Error('REPAIR_INVALID_KEY'); return key.documentId;
}
function digest(command: RepairPublicCommand, sha: IdempotencySha256Utf8Hex, legacyNote?: string) {
  const payload = legacyNote !== undefined && (command.operation === 'application.submit' || command.operation === 'application.update')
    ? { ...command.payload, terms: { note: legacyNote,
      ...(command.payload.terms.estimateYuan === undefined ? {} : { estimateYuan: command.payload.terms.estimateYuan }) } }
    : command.payload;
  return hash(JSON.stringify([command.operation, command.objectId, 'expectedVersion' in command ? command.expectedVersion : null, payload]), sha);
}
export function policyMatches(v: unknown, account: string, policyId: string, now: number, kind: 'repair' | 'errand' = 'repair'): v is { revision: number } {
  return record(v) && v.accountId === account && v.policyId === policyId && v.kind === kind && v.active === true
    && v.configurationVersion === CURRENT_COMMISSION_POLICY.version && ver(v.revision) && id(v.approvedBy) && v.basis === '服务费'
    && ver(now) && ver(v.effectiveAt) && v.effectiveAt <= now
    && (v.expiresAt === undefined || v.expiresAt === null || (ver(v.expiresAt) && v.expiresAt > now))
    && v.rateBps === CURRENT_COMMISSION_POLICY.terms[kind].rateBasisPoints
    && v.capFen === CURRENT_COMMISSION_POLICY.terms[kind].capFen;
}
export function publicValue(operation: string, value: unknown): PublicResult | null {
  if (!record(value)) return null;
  if (operation === 'demand.publish' && id(value.demandId) && ver(value.version) && id(value.revisionId)
    && id(value.roundId) && ver(value.roundVersion) && value.state === 'open') return {
      demandId: value.demandId, version: value.version, revisionId: value.revisionId, roundId: value.roundId, roundVersion: value.roundVersion, state: value.state };
  if (operation === 'application.ackPolicy' && ver(value.version) && value.version > 1 && id(value.policyId) && ver(value.acknowledgedAt)) {
    return { policyId: value.policyId, acknowledgedAt: value.acknowledgedAt, version: value.version };
  }
  if (operation === 'application.update' && ver(value.version) && value.version > 1 && id(value.applicationRevisionId)
    && ver(value.rankAt)) return { version: value.version, applicationRevisionId: value.applicationRevisionId, rankAt: value.rankAt };
  if (operation === 'application.submit' && id(value.applicationId) && ver(value.version) && id(value.applicationRevisionId)
    && ver(value.rankAt) && value.state === 'active') return { applicationId: value.applicationId, version: value.version,
      applicationRevisionId: value.applicationRevisionId, rankAt: value.rankAt, state: value.state };
  if (operation === 'trade.selectApplicant' && id(value.tradeId) && ver(value.version) && id(value.termsId) && ver(value.dueAt)
    && ver(value.rateBps) && (value.capFen === undefined || ver(value.capFen))) return { tradeId: value.tradeId,
      version: value.version, termsId: value.termsId, dueAt: value.dueAt, rateBps: value.rateBps,
      ...(value.capFen === undefined ? {} : { capFen: value.capFen as number }) };
  return null;
}

/** All facts, mutations and the public receipt share one transaction. No command is replayed for a query. */
export function createRepairPublicGateway<T>(ports: RepairPublicGatewayPorts<T>) {
  async function authorizedReceipt(tx: T, accountId: string, key: string, objectId: string, operation: string) {
    const row = await ports.readReceipt(tx, key);
    if (!record(row) || row._id !== key || row.accountId !== accountId || row.objectId !== objectId || row.operation !== operation
      || !id(row.requestId) || typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)) return null;
    const value = publicValue(operation, row.value);
    if (!value) return null;
    if (operation === 'demand.publish') {
      const demand = await ports.readDemand(tx, String(value.demandId));
      const revision = await ports.readRevision(tx, String(value.revisionId));
      const round = await ports.readRound(tx, String(value.roundId));
      if (!record(demand) || demand._id !== value.demandId || demand.ownerAccountId !== accountId || demand.kind !== 'repair'
        || !record(revision) || revision._id !== value.revisionId || revision.demandId !== value.demandId
        || !record(round) || round._id !== value.roundId || round.demandId !== value.demandId || round.revisionId !== value.revisionId) return null;
    } else if (operation === 'application.ackPolicy') {
      const application = await ports.readApplication(tx, objectId);
      const revisionId = repairApplicationRevisionId(objectId, Number(value.version), ports.sha256);
      const revision = await ports.readApplicationRevision(tx, revisionId);
      if (!record(application) || application._id !== objectId || application.applicantAccountId !== accountId
        || !ver(application.version) || application.version < Number(value.version) || !record(revision)
        || revision._id !== revisionId || revision.applicationId !== objectId || revision.revision !== value.version
        || revision.action !== 'ackPolicy' || revision.policyAcknowledgedBy !== accountId
        || revision.acknowledgedPolicyId !== value.policyId || revision.policyAcknowledgedAt !== value.acknowledgedAt
        || !ver(revision.policyRevision) || revision.previousRevisionId !== repairApplicationRevisionId(objectId, Number(value.version) - 1, ports.sha256)) return null;
    } else if (operation === 'application.submit' || operation === 'application.update') {
      const applicationId = operation === 'application.update' ? objectId : String(value.applicationId);
      const application = await ports.readApplication(tx, applicationId);
      const revision = await ports.readApplicationRevision(tx, String(value.applicationRevisionId));
      if (!record(application) || application._id !== applicationId || application.applicantAccountId !== accountId
        || !record(revision) || revision._id !== value.applicationRevisionId
        || revision.applicationId !== applicationId || revision.revision !== value.version) return null;
      if (operation === 'application.update') {
        if (revision.action !== 'update' || revision.rankAt !== value.rankAt) return null;
      } else if (application.roundId !== objectId || revision.createdAt !== value.rankAt
        || (revision.action !== 'submit' && revision.action !== 'reapply')) return null;
    } else if (operation === 'trade.selectApplicant') {
      const trade = await ports.readTrade(tx, String(value.tradeId));
      const terms = await ports.readTerms(tx, String(value.termsId));
      const revision = record(trade) && id(trade.demandRevisionId) ? await ports.readRevision(tx, trade.demandRevisionId) : null;
      if (!record(trade) || trade._id !== value.tradeId || trade.publisherAccountId !== accountId || trade.roundId !== objectId
        || (trade.initialTermsId ?? trade.termsId) !== value.termsId || !ver(trade.version) || trade.version < Number(value.version) || !id(trade.demandRevisionId)
        || !record(terms) || terms._id !== value.termsId || terms.tradeId !== value.tradeId
        || terms.revision !== 1 || terms.version !== 1
        || terms.demandRevisionId !== trade.demandRevisionId || terms.demandId !== trade.objectId
        || (terms.initialSourceId !== undefined && terms.initialSourceId !== trade.demandRevisionId)
        || !id(terms.policyId) || terms.policyId !== trade.policyId || terms.capFen != null
        || !id(trade.applicantAccountId) || trade.policyAcknowledgedBy !== trade.applicantAccountId || !ver(trade.policyAcknowledgedAt)
        || !record(revision) || revision._id !== trade.demandRevisionId || revision.demandId !== trade.objectId
        || terms.startAt !== revision.startAt || terms.dueAt !== revision.dueAt || terms.content !== revision.description
        || !record(trade.commissionTerms) || trade.commissionTerms.rateBasisPoints !== value.rateBps || trade.commissionTerms.capFen !== null
        || terms.dueAt !== value.dueAt || terms.rateBps !== value.rateBps) return null;
    } else return null;
    return { requestId: row.requestId, digest: row.digest, value };
  }
  async function submit(input: unknown): Promise<CommandResult<unknown> | null> {
    let legacyNote: string | undefined;
    const c = parseRepairPublicCommand(input, note => { legacyNote = note; });
    if (!c) return null;
    if ((c.operation === 'application.submit' || c.operation === 'application.update')
      && (c.payload.terms.willingToAdvance !== undefined || c.payload.terms.advanceLimitYuan !== undefined))
      return reject(c.requestId, 'invalid-input', 'INVALID_FIELD');
    return ports.runAtomic(async tx => {
      const account = await ports.resolveAccount(tx);
      if (!account) return reject(c.requestId, 'unauthenticated', 'ACCESS_DENIED');
      const key = receiptKey(account, c.objectId, c.operation, c.operationKey, ports.sha256);
      const fingerprint = digest(c, ports.sha256);
      const internalKey = hash(JSON.stringify(['o2o.repair.public-command.v1', account, c.operation, c.objectId, c.operationKey]), ports.sha256);
      const prior = await ports.readReceipt(tx, key);
      if (prior !== null) {
        const original = await authorizedReceipt(tx, account, key, c.objectId, c.operation);
        if (!original) return reject(c.requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
        if (original.digest !== fingerprint) {
          // Older application receipts hashed the untrimmed note. Match only the exact original payload.
          if (legacyNote === undefined || original.digest !== digest(c, ports.sha256, legacyNote)) {
            return reject(c.requestId, 'business-rejected', 'OPERATION_KEY_CONFLICT');
          }
        }
        return { status: 'succeeded', requestId: original.requestId, value: original.value };
      }
      let value: PublicResult;
      if (c.operation === 'application.update' || c.operation === 'application.ackPolicy') {
        const updated = await ports.updateApplication(tx, account, c);
        if (typeof updated === 'string') return reject(c.requestId, updated === 'ACCESS_DENIED' ? 'forbidden' : 'version-conflict', updated);
        value = updated;
      } else if (c.operation === 'demand.publish') {
        const f = c.payload.form;
        const serviceAddress = c.payload.privateData?.serviceAddress;
        const catalog = await ports.catalog(tx, account, f);
        if (!record(catalog) || catalog.communityId !== f.communityId || catalog.categoryId !== f.categoryId
          || !id(catalog.communityName) || !id(catalog.categoryName)) return reject(c.requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
        if (serviceAddress && (catalog.communityNameUnique !== true || serviceAddress.community !== catalog.communityName)) {
          return reject(c.requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
        }
        const demandId = 'repair_demand_v1_' + hash(JSON.stringify(['o2o.repair.public-demand.v1', account, c.operationKey]), ports.sha256);
        const result = await ports.write(tx, account, { protocolVersion: 1, requestId: c.requestId, objectId: demandId,
          operation: 'repair.publish', operationKey: internalKey, payload: { business: 'repair', title: f.title, description: f.description,
            community: catalog.communityName, repairCategory: catalog.categoryName, ...(f.landmark === undefined ? {} : { landmark: f.landmark }),
            imageAssetIds: f.imageIds, ...f.time } }, serviceAddress ? { serviceAddress } : undefined);
        if (!record(result) || result.kind !== 'publication' || result.resultId !== demandId) throw new Error('REPAIR_PUBLICATION_UNCONFIRMED');
        const demand = await ports.readDemand(tx, demandId);
        if (!record(demand) || demand.ownerAccountId !== account || !id(demand.activeRevisionId) || !id(demand.currentRoundId) || !ver(demand.version)) throw new Error('REPAIR_PUBLICATION_UNCONFIRMED');
        const revision = await ports.readRevision(tx, demand.activeRevisionId), round = await ports.readRound(tx, demand.currentRoundId);
        if (!record(revision) || revision.communityId !== f.communityId || revision.categoryId !== f.categoryId
          || !record(round) || !ver(round.version)) throw new Error('REPAIR_CATALOG_MISMATCH');
        value = { demandId, version: demand.version, revisionId: demand.activeRevisionId, roundId: demand.currentRoundId, roundVersion: round.version, state: 'open' };
      } else {
        const round = await ports.readRound(tx, c.objectId);
        if (!record(round) || round._id !== c.objectId || round.version !== c.expectedVersion || round.state !== 'open'
          || !id(round.demandId) || !id(round.revisionId)) return reject(c.requestId, 'version-conflict', 'ROUND_STALE');
        const demand = await ports.readDemand(tx, round.demandId), revision = await ports.readRevision(tx, round.revisionId);
        if (!record(demand) || demand.kind !== 'repair' || demand.currentRoundId !== c.objectId || demand.activeRevisionId !== round.revisionId
          || !ver(demand.version) || !record(revision) || revision._id !== round.revisionId || revision.demandId !== round.demandId
          || !ver(revision.timeVersion) || !ver(revision.priceVersion) || !ver(revision.dueAt)) return reject(c.requestId, 'version-conflict', 'DEMAND_STALE');
        if (c.operation === 'application.submit') {
          const p = c.payload;
          if (demand.ownerAccountId === account || p.revisionId !== round.revisionId || p.timeVersion !== revision.timeVersion || p.priceVersion !== revision.priceVersion)
            return reject(c.requestId, 'version-conflict', 'APPLICATION_STALE');
          const profile = await ports.profile(tx, account, p.profileId);
          if (!record(profile) || profile._id !== p.profileId || profile.accountId !== account || profile.kind !== 'repair' || profile.active !== true)
            return reject(c.requestId, 'forbidden', 'PROFILE_NOT_VISIBLE');
          let policyRevision: number | undefined;
          if (p.acknowledged && p.policyId) {
            const policy = await ports.policy(tx, account, p.policyId);
            if (!policyMatches(policy, account, p.policyId, ports.nowMilliseconds())) return reject(c.requestId, 'business-rejected', 'POLICY_UNCONFIRMED');
            policyRevision = policy.revision;
          }
          const acknowledgedAt = p.acknowledged === true ? ports.nowMilliseconds() : undefined;
          if (acknowledgedAt !== undefined && !ver(acknowledgedAt)) throw new Error('REPAIR_ACKNOWLEDGEMENT_UNCONFIRMED');
          const result = await ports.write(tx, account, { protocolVersion: 1, requestId: c.requestId, objectId: round.demandId,
            operation: 'repair.apply', operationKey: internalKey, expectedVersion: demand.version, payload: {
              acceptedTimeVersion: p.timeVersion, ...(p.terms.note === undefined ? {} : { explanation: p.terms.note }),
              ...(p.terms.estimateYuan === undefined ? {} : { estimatedServiceFeeYuan: p.terms.estimateYuan }) } },
          { profileId: p.profileId, ...(p.acknowledged === true && p.policyId && acknowledgedAt !== undefined
            ? { acknowledgedPolicyId: p.policyId, policyRevision, policyAcknowledgedBy: account, policyAcknowledgedAt: acknowledgedAt } : {}) });
          if (!record(result) || result.kind !== 'application' || !id(result.resultId)) throw new Error('REPAIR_APPLICATION_UNCONFIRMED');
          const application = await ports.readApplication(tx, result.resultId);
          if (!record(application) || application.applicantAccountId !== account || application.roundId !== c.objectId
            || !ver(application.version) || !id(application.activeRevisionId) || !ver(application.rankAt)) throw new Error('REPAIR_APPLICATION_UNCONFIRMED');
          const applicationRevision = await ports.readApplicationRevision(tx, application.activeRevisionId);
          if (!record(applicationRevision) || applicationRevision.profileId !== p.profileId
            || applicationRevision.acknowledgedPolicyId !== (p.acknowledged === true ? p.policyId : undefined)
            || applicationRevision.policyRevision !== policyRevision
            || (p.acknowledged === true && (applicationRevision.policyAcknowledgedBy !== account
              || applicationRevision.policyAcknowledgedAt !== acknowledgedAt))) throw new Error('REPAIR_APPLICATION_EVIDENCE_MISMATCH');
          value = { applicationId: result.resultId, version: application.version, applicationRevisionId: application.activeRevisionId, rankAt: application.rankAt, state: 'active' };
        } else {
          const p = c.payload;
          if (demand.ownerAccountId !== account) return reject(c.requestId, 'forbidden', 'ACCESS_DENIED');
          if (p.demandVersion !== demand.version || p.timeVersion !== revision.timeVersion || p.priceVersion !== revision.priceVersion)
            return reject(c.requestId, 'version-conflict', 'DEMAND_STALE');
          const application = await ports.readApplication(tx, p.applicationId), appRevision = await ports.readApplicationRevision(tx, p.applicationRevisionId);
          if (!record(application) || application._id !== p.applicationId || application.roundId !== c.objectId || application.objectId !== round.demandId
            || application.status !== 'active' || application.version !== p.applicationVersion || application.activeRevisionId !== p.applicationRevisionId
            || !id(application.applicantAccountId) || !record(appRevision) || appRevision._id !== p.applicationRevisionId
            || appRevision.applicationId !== p.applicationId || appRevision.acknowledgedPolicyId !== p.policyId || !id(appRevision.profileId)
            || appRevision.policyAcknowledgedBy !== application.applicantAccountId || !ver(appRevision.policyAcknowledgedAt)
            || appRevision.policyAcknowledgedAt > ports.nowMilliseconds())
            return reject(c.requestId, 'version-conflict', 'APPLICATION_STALE');
          const profile = await ports.profile(tx, application.applicantAccountId, appRevision.profileId);
          if (!record(profile) || profile._id !== appRevision.profileId || profile.accountId !== application.applicantAccountId
            || profile.kind !== 'repair' || profile.active !== true) return reject(c.requestId, 'forbidden', 'PROFILE_NOT_VISIBLE');
          const policy = await ports.policy(tx, application.applicantAccountId, p.policyId);
          if (!matchesRepairApplicationRevision(application, appRevision, ports.sha256)
            || !policyMatches(policy, application.applicantAccountId, p.policyId, ports.nowMilliseconds())
            || appRevision.policyRevision !== policy.revision)
            return reject(c.requestId, 'business-rejected', 'POLICY_UNCONFIRMED');
          const authorization = await prepareRepairAuthorization(ports, tx, account, application.applicantAccountId, round.revisionId);
          const selected = await ports.select(tx, account, { protocolVersion: 1, requestId: c.requestId, objectId: round.demandId,
            operation: 'request.select', operationKey: internalKey, expectedVersion: demand.version, payload: {
              applicationId: p.applicationId, applicationVersion: p.applicationVersion, applicationRevisionId: p.applicationRevisionId, acceptedTimeVersion: p.timeVersion } }, authorization);
          if (!record(selected) || selected.kind !== 'selected' || !id(selected.transactionId) || !ver(selected.confirmedAt)) throw new Error('REPAIR_SELECTION_UNCONFIRMED');
          if (!ver(revision.startAt) || revision.startAt >= revision.dueAt || typeof revision.description !== 'string') throw new Error('REPAIR_TERMS_UNCONFIRMED');
          const terms = await ports.createTerms(tx, { tradeId: selected.transactionId, demandId: String(round.demandId), demandRevisionId: round.revisionId,
            ...(authorization.initialSourceId ? { initialSourceId: authorization.initialSourceId } : {}),
            policyId: p.policyId, startAt: revision.startAt, dueAt: revision.dueAt, content: revision.description,
            rateBps: CURRENT_COMMISSION_POLICY.terms.repair.rateBasisPoints, capFen: null,
            policyAcknowledgedBy: application.applicantAccountId, policyAcknowledgedAt: appRevision.policyAcknowledgedAt }, selected.confirmedAt);
          if (!record(terms) || !id(terms._id) || terms.tradeId !== selected.transactionId || terms.dueAt !== revision.dueAt
            || terms.rateBps !== CURRENT_COMMISSION_POLICY.terms.repair.rateBasisPoints || terms.capFen != null
            || terms.version !== 1 || terms.revision !== 1 || terms.initialSourceId !== authorization.initialSourceId) throw new Error('REPAIR_TERMS_UNCONFIRMED');
          const storedTerms = await ports.readTerms(tx, terms._id);
          if (!record(storedTerms) || storedTerms._id !== terms._id || storedTerms.tradeId !== selected.transactionId
            || storedTerms.dueAt !== terms.dueAt || storedTerms.rateBps !== terms.rateBps || storedTerms.version !== terms.version || storedTerms.revision !== 1
            || storedTerms.policyId !== p.policyId || storedTerms.demandId !== round.demandId || storedTerms.demandRevisionId !== round.revisionId
            || storedTerms.initialSourceId !== authorization.initialSourceId || storedTerms.startAt !== revision.startAt || storedTerms.content !== revision.description
            || storedTerms.capFen != null) throw new Error('REPAIR_TERMS_UNCONFIRMED');
          const trade = await ports.readTrade(tx, selected.transactionId);
          if (!record(trade) || trade._id !== selected.transactionId || !ver(trade.version) || trade.termsId !== terms._id
            || trade.demandRevisionId !== round.revisionId || trade.publisherAccountId !== account || trade.policyId !== p.policyId
            || trade.applicantAccountId !== application.applicantAccountId || trade.state !== 'active' || trade.dueAt !== revision.dueAt
            || trade.confirmedAt !== selected.confirmedAt
            || trade.policyAcknowledgedBy !== application.applicantAccountId || trade.policyAcknowledgedAt !== appRevision.policyAcknowledgedAt) throw new Error('REPAIR_TRADE_UNCONFIRMED');
          value = { tradeId: selected.transactionId, version: trade.version, termsId: terms._id, dueAt: revision.dueAt, rateBps: terms.rateBps };
        }
      }
      const projection = publicValue(c.operation, value);
      if (!projection) throw new Error('REPAIR_RESULT_INVALID');
      await ports.createReceipt(tx, key, { _id: key, accountId: account, objectId: c.objectId, operation: c.operation,
        requestId: c.requestId, digest: fingerprint, value: projection });
      return { status: 'succeeded', requestId: c.requestId, value: projection };
    });
  }
  async function query(input: unknown): Promise<CommandResult<unknown>> {
    const q = parseOperationResultQuery(input);
    if (!q) throw new Error('REPAIR_INVALID_QUERY');
    const operation = q.payload.module === 'demand' && q.payload.originalOperation === 'publish' ? 'demand.publish'
      : q.payload.module === 'application' && q.payload.originalOperation === 'submit' ? 'application.submit'
      : q.payload.module === 'application' && q.payload.originalOperation === 'update' ? 'application.update'
      : q.payload.module === 'application' && q.payload.originalOperation === 'ackPolicy' ? 'application.ackPolicy'
      : q.payload.module === 'trade' && q.payload.originalOperation === 'selectApplicant' ? 'trade.selectApplicant' : null;
    if (!operation) return reject(q.requestId, 'invalid-input', 'INVALID_OBJECT');
    return ports.runAtomic(async tx => {
      const account = await ports.resolveAccount(tx);
      if (!account) return reject(q.requestId, 'unauthenticated', 'ACCESS_DENIED');
      const key = receiptKey(account, q.objectId, operation, q.payload.originalOperationKey, ports.sha256);
      const original = await authorizedReceipt(tx, account, key, q.objectId, operation);
      return original ? { status: 'succeeded', requestId: q.requestId, value: { original: { status: 'succeeded',
        requestId: original.requestId, value: original.value } } } : { status: 'unknown', requestId: q.requestId };
    });
  }
  return { submit, query, contact: (q: NonNullable<ReturnType<typeof parseRepairContactQuery>>) => readRepairTradeContact(ports, q) };
}
