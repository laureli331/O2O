import { copyData } from '../contracts/repair-public-command';
import { parseCommandEnvelope } from '../contracts/command';
import { parseErrandPublicPublication, buildErrandPublication } from '../contracts/errand-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId } from '../contracts/idempotency';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { errandRoundId } from './repair-application-version';
import { readErrandTradeBinding } from './errand-trade-read';
import { rejectRepairPublic, type RepairPublicGatewayPorts } from './repair-public-gateway';
import type { ErrandCatalogResolver } from './errand-public-entry';

type Row = Record<string, unknown>;
function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }

interface Ports<T> extends AccountWriteControlStore<T> {
  readonly base: RepairPublicGatewayPorts<T>;
  readonly catalog: ErrandCatalogResolver<T>;
  readonly readQualification: (tx: T, account: string) => Promise<unknown>;
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  readonly toEpochMilliseconds: (value: string) => number;
  readonly save: (tx: T, input: { demandId: string; oldRoundId: string; newRoundId: string; historicalDemand: Row;
    demandPatch: Row; privateRecord: Row; round: Row }) => Promise<void>;
}

/** Reopening creates a new round; the previous selected round remains readable. */
export function createErrandReopen<T>(p: Ports<T>) {
  const b = p.base;
  async function execute(input: unknown, query: boolean) {
    const q = query ? parseOperationResultQuery(input) : null;
    const parsed = query ? null : parseCommandEnvelope(copyData(input));
    const c = parsed?.ok ? parsed.value : null;
    if (query ? !q || q.payload.module !== 'demand' || q.payload.originalOperation !== 'reopen' : !c || c.operation !== 'reopen') return null;
    const requestId = c?.requestId ?? q!.requestId, demandId = c?.objectId ?? q!.objectId;
    const operationKey = c?.operationKey ?? q!.payload.originalOperationKey;
    let publication: ReturnType<typeof parseErrandPublicPublication> = null;
    let previousRoundId: string | null = null;
    if (c) {
      if (!positive(c.expectedVersion) || !row(c.payload) || !id(c.payload.previousRoundId)
        || Object.keys(c.payload).some(k => !['previousRoundId', 'form', 'privateData'].includes(k)))
        return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
      previousRoundId = c.payload.previousRoundId;
      publication = parseErrandPublicPublication({ protocolVersion: 1, requestId, operationKey, objectId: 'me', operation: 'publish',
        payload: { form: c.payload.form, privateData: c.payload.privateData } });
      if (!publication) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
    }
    return b.runAtomic(async tx => {
      const account = await b.resolveAccount(tx);
      const demand = await b.readDemand(tx, demandId);
      if (!account || !row(demand) || demand._id !== demandId || demand.kind !== 'errand' || demand.ownerAccountId !== account)
        return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
      const actualKey = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, demandId]), operation: 'public.demand.reopen', operationKey }, b.sha256);
      if (!actualKey.ok) throw Error('ERRAND_REOPEN_KEY_INVALID');
      const digest = c && publication ? b.sha256(JSON.stringify([c.expectedVersion, previousRoundId, publication.form,
        publication.communityId, publication.categoryId, publication.addresses, publication.purchaseDetail, publication.estimatedGoodsYuan])) : null;
      const prior = await b.readReceipt(tx, actualKey.documentId);
      if (prior !== null) {
        if (!row(prior) || prior.accountId !== account || prior.objectId !== demandId || prior.operation !== 'demand.reopen'
          || !id(prior.requestId) || !row(prior.value) || !id(prior.value.roundId) || !positive(prior.value.version)
          || !positive(prior.value.roundVersion) || !positive(prior.value.listedAt)) return rejectRepairPublic(requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
        const round = await b.readRound(tx, prior.value.roundId);
        if (!row(round) || round.demandId !== demandId || round.openedAt !== prior.value.listedAt)
          return rejectRepairPublic(requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
        if (digest && digest !== prior.digest) return rejectRepairPublic(requestId, 'business-rejected', 'OPERATION_KEY_CONFLICT');
        const value = { roundId: prior.value.roundId, roundVersion: prior.value.roundVersion, listedAt: prior.value.listedAt, version: prior.value.version };
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return query ? { status: 'succeeded', requestId, value: { original } } as const : original;
      }
      if (!c || !publication || !previousRoundId || !digest) return { status: 'unknown', requestId } as const;
      const now = b.nowMilliseconds();
      if (!positive(now) || demand.status !== 'selected' || demand.currentRoundId !== previousRoundId || demand.version !== c.expectedVersion
        || !positive(demand.round) || !positive(demand.version) || !positive(demand.timeVersion) || demand.round >= Number.MAX_SAFE_INTEGER
        || demand.version >= Number.MAX_SAFE_INTEGER || demand.timeVersion >= Number.MAX_SAFE_INTEGER || demand.errandApplicationKeyVersion !== 1
        || publication.communityId !== demand.communityId || publication.categoryId !== demand.categoryId
        || publication.form.title !== demand.title || publication.form.description !== demand.description
        || (publication.form.landmark ?? undefined) !== (demand.landmark ?? undefined)) return rejectRepairPublic(requestId, 'business-rejected', 'REOPEN_NOT_ALLOWED');
      const round = await b.readRound(tx, previousRoundId);
      if (!row(round) || round.terminalState !== 'cancelled' || !id(round.terminalTradeId)) return rejectRepairPublic(requestId, 'business-rejected', 'REOPEN_NOT_ALLOWED');
      const binding = await readErrandTradeBinding({ ...b, readPrivate: p.readPrivate }, tx, round.terminalTradeId, account, true);
      if (!binding || binding.trade.state !== 'cancelled' || binding.trade.roundId !== previousRoundId)
        return rejectRepairPublic(requestId, 'business-rejected', 'REOPEN_NOT_ALLOWED');
      if (!evaluateAccountQualification(account, await p.readQualification(tx, account)).qualified)
        return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
      const catalog = await p.catalog(tx, account, publication);
      if (!row(catalog) || catalog.communityId !== publication.communityId || catalog.categoryId !== publication.categoryId
        || catalog.taskType !== demand.taskType || !id(catalog.communityName) || catalog.contentApproved !== true || catalog.addressesVerified !== true)
        return rejectRepairPublic(requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
      const plan = buildErrandPublication(publication, demandId, operationKey, catalog.communityName, String(catalog.taskType));
      if (!plan.ok) return rejectRepairPublic(requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
      const start = p.toEpochMilliseconds(plan.value.publicProjection.startDateTime), end = p.toEpochMilliseconds(plan.value.publicProjection.endDateTime);
      if (!positive(start) || !positive(end) || start <= now || end <= start) return rejectRepairPublic(requestId, 'business-rejected', 'DEMAND_FIELDS_INVALID');
      const privateId = demand.round === 1 ? demandId : demand.privateRevisionId;
      if (!id(privateId) || (demand.round === 1 ? demand.privateRevisionId !== undefined && demand.privateRevisionId !== demandId
        : privateId !== previousRoundId)) return rejectRepairPublic(requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
      const privateSource = await b.readDemandPrivate(tx, privateId);
      if (!row(privateSource) || privateSource._id !== privateId || privateSource.accountId !== account
        || (demand.round !== 1 && privateSource.roundId !== previousRoundId))
        return rejectRepairPublic(requestId, 'forbidden', 'RESULT_NOT_VISIBLE');
      const roundNo = demand.round + 1, version = demand.version + 1, newRoundId = errandRoundId(demandId, roundNo, b.sha256);
      await claimAccountWriteControl(tx, account, p);
      const { purchaseDescription, goodsEstimateFen } = plan.value.publicProjection;
      const historicalDemand = Object.fromEntries(['_id', 'kind', 'status', 'ownerAccountId', 'round', 'currentRoundId', 'activeRevisionId',
        'errandApplicationKeyVersion', 'version', 'taskType', 'applicationIds', 'serviceStartsAtEpochMs', 'serviceExpiresAtEpochMs',
        'description', 'serviceFeeFen', 'privateRevisionId'].map(k => [k, demand[k]]));
      await p.save(tx, { demandId, oldRoundId: previousRoundId, newRoundId, historicalDemand,
        demandPatch: { status: 'open', round: roundNo, version, timeVersion: demand.timeVersion + 1, currentRoundId: newRoundId,
          activeRevisionId: demandId, privateRevisionId: newRoundId, applicationIds: [], serviceStartsAtEpochMs: start, serviceExpiresAtEpochMs: end,
          serviceFeeFen: plan.value.publicProjection.serviceFeeFen, listedAt: now },
        privateRecord: { _id: newRoundId, roundId: newRoundId, accountId: account, ...publication.addresses, attachmentAssetIds: [],
          ...(purchaseDescription === undefined ? {} : { purchaseDescription }), ...(goodsEstimateFen === undefined ? {} : { goodsEstimateFen }) },
        round: { _id: newRoundId, demandId, revisionId: demandId, roundNo, state: 'open', version: 1, openedAt: now, createdAt: now, updatedAt: now } });
      const value = { roundId: newRoundId, roundVersion: 1, listedAt: now, version };
      await b.createReceipt(tx, actualKey.documentId, { _id: actualKey.documentId, accountId: account, objectId: demandId,
        operation: 'demand.reopen', requestId, digest, value });
      return { status: 'succeeded', requestId, value } as const;
    });
  }
  return { execute };
}
