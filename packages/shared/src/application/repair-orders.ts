import type { parseRepairOrdersQuery } from '../contracts/repair-public-command';
import type { CommandResult } from '../contracts/result';
import { isCnyFen } from '../contracts/money';
import { validateRepairApplicationNote } from '../contracts/request-application-command';
import { matchesRepairApplicationRevision, repairApplicationRevisionId } from './repair-application-version';
import { readRepairApplicationTerms, type DetailPorts } from './repair-detail';
import { publicRepairRevision } from './repair-request-version';
import { readRepairTradeBinding, type ContactReadPorts } from './repair-trade-contact';
import { projectRepairTradeCard } from './repair-trade-detail';
import { readErrandTradeBinding, errandTradeCard } from './errand-trade-read';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Query = NonNullable<ReturnType<typeof parseRepairOrdersQuery>>;
type Owner = 'application' | 'publisher' | 'applicant';
type Ports<T> = ContactReadPorts<T> & Pick<DetailPorts<T>, 'sha256' | 'readPrivate' | 'profile' | 'readRevision' | 'readApplicationRevision'>
  & Pick<RepairPublicGatewayPorts<T>, 'runAtomic'> & {
    readonly pageSize: number;
    readonly scanLimit: number;
    readonly listIds: (tx: T, owner: Owner, account: string, offset: number, limit: number) => Promise<readonly string[]>;
    readonly encode: (account: string, fields: readonly unknown[]) => string;
    readonly decode: (account: string, cursor: string) => unknown;
  };

function row(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function projectRepairApplicant(value: unknown) {
  if (!row(value) || !id(value.applicationId) || !positive(value.version) || !id(value.applicationRevisionId)
    || !id(value.roundId) || !id(value.demandId) || !id(value.displayName) || !id(value.profileRef)
    || !positive(value.rankAt) || value.rankAt > 8640000000000000 - 28800000 || !positive(value.timeVersion) || !positive(value.priceVersion)
    || (value.state !== '申请中' && value.state !== '待重新接受' && value.state !== '已失效'
      && value.state !== '已撤回' && value.state !== '未选中' && value.state !== '已选中')
    || (value.estimateFen !== undefined && !isCnyFen(value.estimateFen))
    || (value.acknowledgedPolicyId !== undefined && !id(value.acknowledgedPolicyId))) return null;
  const note = validateRepairApplicationNote(value.note);
  if (!note.ok) return null;
  return {
    applicationId: value.applicationId, version: value.version, applicationRevisionId: value.applicationRevisionId,
    roundId: value.roundId, demandId: value.demandId, displayName: value.displayName, profileRef: value.profileRef,
    state: value.state, rankAt: value.rankAt, timeVersion: value.timeVersion, priceVersion: value.priceVersion,
    ...(note.value ? { note: note.value } : {}), ...(isCnyFen(value.estimateFen) ? { estimateFen: value.estimateFen } : {}),
    ...(id(value.acknowledgedPolicyId) ? { acknowledgedPolicyId: value.acknowledgedPolicyId } : {}),
  } as const;
}

export type MineApplicant = NonNullable<ReturnType<typeof projectRepairApplicant>>;
export type MineTrade = NonNullable<ReturnType<typeof projectRepairTradeCard>>;

async function readApplication<T>(tx: T, ports: Ports<T>, account: string, key: string) {
  const main = await ports.readApplication(tx, key);
  if (!row(main) || main._id !== key || main.applicantAccountId !== account || !id(main.objectId)) throw Error('INVALID_OWNER');
  const demand = await ports.readDemand(tx, main.objectId);
  if (!row(demand) || demand._id !== main.objectId || demand.ownerAccountId === account) throw Error('INVALID_DEMAND');
  if (demand.kind !== 'repair') return null;
  if (main.demandId !== main.objectId || !id(main.roundId) || !positive(main.round) || !positive(demand.round)
    || main.round > demand.round || !id(main.activeRevisionId) || !positive(main.version) || !positive(main.acceptedDemandVersion)) {
    throw Error('INVALID_APPLICATION');
  }
  const revision = await ports.readApplicationRevision(tx, main.activeRevisionId);
  if (!matchesRepairApplicationRevision(main, revision, ports.sha256)) throw Error('INVALID_REVISION');
  const round = await ports.readRound(tx, main.roundId);
  if (!row(round) || round._id !== main.roundId || round.demandId !== demand._id || round.roundNo !== main.round
    || !id(round.revisionId) || !positive(round.version)) throw Error('INVALID_ROUND');
  const current = await ports.readRevision(tx, round.revisionId);
  if (!row(current) || current._id !== round.revisionId || current.demandId !== demand._id || !publicRepairRevision(current)) {
    throw Error('INVALID_DEMAND_REVISION');
  }
  if (main.round === demand.round && (demand.currentRoundId !== main.roundId || demand.activeRevisionId !== round.revisionId
    || !Array.isArray(demand.applicationIds) || !demand.applicationIds.includes(key))) throw Error('INVALID_CURRENT_ROUND');

  let state;
  let termsRevision = revision;
  if (main.status === 'withdrawn' && revision.action === 'withdraw') {
    state = '已撤回';
    const priorId = repairApplicationRevisionId(key, main.version - 1, ports.sha256);
    const prior = await ports.readApplicationRevision(tx, priorId);
    if (!matchesRepairApplicationRevision({ ...main, activeRevisionId: priorId, version: main.version - 1 }, prior, ports.sha256)
      || prior.action === 'withdraw' || prior.priceVersion !== revision.priceVersion) throw Error('INVALID_WITHDRAWAL');
    termsRevision = prior;
  } else if (revision.action === 'withdraw') throw Error('INVALID_APPLICATION_STATE');
  else if (round.state === 'selected') {
    if (!id(round.selectedApplicationId)) throw Error('MISSING_WINNER');
    const winner = await ports.readApplication(tx, round.selectedApplicationId);
    if (!row(winner) || winner._id !== round.selectedApplicationId || winner.status !== 'selected'
      || winner.objectId !== main.objectId || winner.roundId !== main.roundId || !id(winner.applicantAccountId)
      || (key === winner._id) !== (main.status === 'selected')) throw Error('INVALID_WINNER');
    state = key === winner._id ? '已选中' : '未选中';
  } else if (main.status !== 'active') throw Error('INVALID_APPLICATION_STATE');
  else if (round.state !== 'open' || demand.status !== 'open' || main.round !== demand.round
    || revision.priceVersion !== current.priceVersion || Number(current.startAt) <= ports.nowMilliseconds()) state = '已失效';
  else if (revision.timeVersion !== current.timeVersion) state = '待重新接受';
  else if (main.acceptedDemandVersion !== demand.version || main.acceptedDemandRevisionId !== round.revisionId) state = '已失效';
  else state = '申请中';

  if (!id(termsRevision._id) || !id(termsRevision.profileId)) throw Error('MISSING_PROFILE');
  const { profile, details } = await readRepairApplicationTerms(tx, ports, key, account, termsRevision._id, termsRevision.profileId);
  if (!row(profile) || profile._id !== termsRevision.profileId || profile.accountId !== account || profile.kind !== 'repair') {
    throw Error('INVALID_PROFILE');
  }
  const result = projectRepairApplicant({
    applicationId: key, version: main.version, applicationRevisionId: main.activeRevisionId, roundId: main.roundId,
    demandId: main.objectId, displayName: id(profile.displayName) ? profile.displayName : '接单员', profileRef: termsRevision.profileId,
    state, rankAt: main.rankAt, timeVersion: revision.timeVersion, priceVersion: revision.priceVersion,
    note: details.explanation || undefined, estimateFen: details.estimatedServiceFeeFen ?? undefined,
    acknowledgedPolicyId: termsRevision.policyAcknowledgedBy === account ? termsRevision.acknowledgedPolicyId : undefined,
  });
  if (!result) throw Error('INVALID_APPLICANT');
  return result;
}

async function readTrade<T>(tx: T, ports: Ports<T>, account: string, key: string) {
  const binding = await readRepairTradeBinding(ports, tx, key, account);
  if (!binding) {
    const errand = await readErrandTradeBinding(ports, tx, key, account, true);
    if (errand) return errandTradeCard(errand, account);
    if (binding === undefined) return null;
    throw Error('INVALID_TRADE');
  }
  const { trade, publisher, selected } = binding;
  if (!id(trade.applicationRevisionId) || !matchesRepairApplicationRevision(selected,
    await ports.readApplicationRevision(tx, trade.applicationRevisionId), ports.sha256)) throw Error('INVALID_SELECTED_VERSION');
  const card = projectRepairTradeCard({ tradeId: key, version: trade.version, roundId: trade.roundId, kind: '维修',
    side: account === publisher ? '发布方' : '相对方', state: trade.state, termsId: trade.termsId, dueAt: trade.dueAt,
    endedAt: trade.endedAt ?? undefined });
  if (!card || (card.endedAt && card.endedAt > ports.nowMilliseconds())) throw Error('INVALID_TRADE_CARD');
  return card;
}

async function accountIds<T>(tx: T, ports: Ports<T>, account: string, query: Query) {
  const owners: Owner[] = query.operation === 'mine' ? ['application'] : query.side === '发布方' ? ['publisher']
    : query.side === '相对方' ? ['applicant'] : ['publisher', 'applicant'];
  const ids = new Set<string>();
  for (const owner of owners) {
    let offset = 0;
    while (true) {
      const limit = Math.min(50, ports.scanLimit + 1 - ids.size);
      const page = await ports.listIds(tx, owner, account, offset, limit);
      if (page.length > limit) throw Error('INVALID_PAGE');
      for (const key of page) {
        if (!id(key) || ids.has(key)) throw Error('INVALID_ACCOUNT_INDEX');
        ids.add(key);
      }
      if (ids.size > ports.scanLimit) throw Error('ACCOUNT_SCAN_LIMIT');
      if (page.length < limit) break;
      offset += page.length;
    }
  }
  return [...ids].sort().reverse();
}

export function readRepairOrders<T>(ports: Ports<T>, query: Query):
  Promise<CommandResult<{ items: (MineApplicant | MineTrade)[]; nextCursor?: string }>> {
  const { requestId, operation, state, side, cursor } = query;
  const invalid = { status: 'rejected', requestId, error: { category: 'invalid-input', code: 'CURSOR_INVALID', requestId } } as const;
  return ports.runAtomic(async tx => {
    const account = await ports.resolveAccount(tx);
    if (!account) return { status: 'rejected', requestId, error: { category: 'forbidden', code: 'ACCESS_DENIED', requestId } };
    const scope = ['repair-orders', 1, operation, query.kind ?? null, side ?? null, state ?? null];
    let anchor: string | undefined;
    if (cursor) {
      const decoded = ports.decode(account, cursor);
      if (!Array.isArray(decoded) || decoded.length !== scope.length + 1 || !scope.every((part, index) => decoded[index] === part)
        || !id(decoded[scope.length])) return invalid;
      anchor = decoded[scope.length];
    }
    const ids = await accountIds(tx, ports, account, query);
    if (anchor && !ids.includes(anchor)) return invalid;
    const items: (MineApplicant | MineTrade)[] = [];
    let last: string | undefined;
    for (const key of ids.slice(anchor ? ids.indexOf(anchor) + 1 : 0)) {
      const item = operation === 'mine' ? await readApplication(tx, ports, account, key) : await readTrade(tx, ports, account, key);
      if (!item || (query.kind && 'kind' in item && item.kind !== query.kind)
        || (state && item.state !== state) || (side && (!('side' in item) || item.side !== side))) continue;
      if (items.length === ports.pageSize) {
        return { status: 'succeeded', requestId, value: { items, nextCursor: ports.encode(account, [...scope, last]) } };
      }
      items.push(item);
      last = key;
    }
    return { status: 'succeeded', requestId, value: { items } };
  });
}
