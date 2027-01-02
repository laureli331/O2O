import { errandApplicationId, errandRoundId, matchesRepairApplicationRevision } from './repair-application-version';
import { isCnyFen } from '../contracts/money';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';

type Ports<T> = {
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readDemand: (tx: T, id: string) => Promise<unknown>;
  readonly readRound: (tx: T, id: string) => Promise<unknown>;
  readonly readApplication: (tx: T, id: string) => Promise<unknown>;
  readonly readRevision: (tx: T, id: string) => Promise<unknown>;
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  readonly profile: (tx: T, accountId: string, profileId: string) => Promise<unknown>;
  readonly applicantContext: (tx: T, accountId: string) => Promise<unknown>;
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly cursor: { encode(account: string, fields: readonly unknown[]): string; decode(account: string, cursor: string): unknown };
  readonly pageSize: number;
};

function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }

/** Read a round in one snapshot. Only the publisher enumerates; others can see their own record. */
export async function readErrandRoster<T>(tx: T, p: Ports<T>, roundId: string, cursor?: string) {
  const account = await p.resolveAccount(tx);
  if (!account) return { kind: 'forbidden' } as const;
  const round = await p.readRound(tx, roundId);
  if (!record(round) || round._id !== roundId || !id(round.demandId) || !positive(round.roundNo)
    || roundId !== errandRoundId(round.demandId, round.roundNo, p.sha256)) return { kind: 'forbidden' } as const;
  const demand = await p.readDemand(tx, round.demandId);
  if (!record(demand) || demand._id !== round.demandId || demand.kind !== 'errand' || demand.status !== 'open' || round.state !== 'open' || demand.currentRoundId !== roundId
    || demand.round !== round.roundNo || round.revisionId !== demand._id || demand.activeRevisionId !== demand._id
    || demand.errandApplicationKeyVersion !== 1 || !id(demand.ownerAccountId)
    || !positive(demand.version) || !positive(demand.timeVersion) || !isCnyFen(demand.serviceFeeFen)
    || !Array.isArray(demand.applicationIds) || !demand.applicationIds.every(id)
    || new Set(demand.applicationIds).size !== demand.applicationIds.length
    || demand.applicationIds.some(key => !key.startsWith('errand_app_v1_'))) return { kind: 'forbidden' } as const;
  const owner = demand.ownerAccountId === account;
  const keys = owner ? demand.applicationIds : demand.applicationIds.filter(key => key === errandApplicationId(roundId, account, p.sha256));
  if (!owner && !keys.length) return { kind: 'forbidden' } as const;
  const items = [];
  for (const key of keys) {
    const main = await p.readApplication(tx, key);
    if (!record(main) || main._id !== key || main.objectId !== demand._id || main.demandId !== demand._id
      || main.roundId !== roundId || main.round !== demand.round || !id(main.applicantAccountId)
      || (!owner && main.applicantAccountId !== account) || !id(main.activeRevisionId)
      || !positive(main.version) || !positive(main.rankAt)) return { kind: 'forbidden' } as const;
    const revision = await p.readRevision(tx, main.activeRevisionId);
    if (!matchesRepairApplicationRevision(main, revision, p.sha256)) return { kind: 'forbidden' } as const;
    if (main.status === 'withdrawn' && revision.action === 'withdraw') continue;
    if (main.status !== 'active' || revision.action === 'withdraw') continue;
    if (main.acceptedDemandVersion !== demand.version || main.acceptedTimeVersion !== demand.timeVersion
      || main.acceptedServiceFeeFen !== demand.serviceFeeFen || revision.priceVersion !== demand.version) continue;
    const privateRow = await p.readPrivate(tx, main.activeRevisionId);
    if (!record(privateRow) || privateRow._id !== main.activeRevisionId || privateRow.revisionId !== main.activeRevisionId
      || privateRow.applicationId !== key || privateRow.accountId !== main.applicantAccountId || privateRow.version !== 1
      || privateRow.acceptedServiceFeeFen !== main.acceptedServiceFeeFen || !isCnyFen(main.acceptedServiceFeeFen)
      || !record(privateRow.advanceTerms)) return { kind: 'forbidden' } as const;
    const advance = privateRow.advanceTerms;
    if (typeof advance.willingToAdvance !== 'boolean' || (advance.willingToAdvance
      ? !isCnyFen(advance.advanceLimitFen) || advance.advanceLimitFen <= 0 : advance.advanceLimitFen !== null)) return { kind: 'forbidden' } as const;
    const context = await p.applicantContext(tx, main.applicantAccountId);
    if (!record(context) || context.accountId !== main.applicantAccountId || !id(context.profileId)) return { kind: 'forbidden' } as const;
    const profile = await p.profile(tx, main.applicantAccountId, context.profileId);
    if (!record(profile) || profile._id !== context.profileId || profile.accountId !== main.applicantAccountId
      || profile.kind !== 'errand' || profile.active !== true || !id(profile.displayName)) return { kind: 'forbidden' } as const;
    items.push({ applicationId: key, version: main.version, applicationRevisionId: main.activeRevisionId,
      roundId, demandId: demand._id, displayName: profile.displayName, profileRef: context.profileId,
      state: 'active', rankAt: main.rankAt, timeVersion: main.acceptedTimeVersion, priceVersion: revision.priceVersion,
      ...(typeof privateRow.explanation === 'string' ? { note: privateRow.explanation } : {}),
      ...(revision.acknowledgedPolicyId && id(revision.acknowledgedPolicyId) ? { acknowledgedPolicyId: revision.acknowledgedPolicyId } : {}),
      ...(owner || main.applicantAccountId === account ? { willingToAdvance: advance.willingToAdvance, advanceLimitFen: advance.advanceLimitFen } : {}) });
  }
  items.sort((a, b) => a.rankAt - b.rankAt || (a.applicationId < b.applicationId ? -1 : a.applicationId > b.applicationId ? 1 : 0));
  let offset = 0;
  const scope = JSON.stringify(['errand-roster', roundId, demand.version, items.map(i => [i.applicationId, i.version])]);
  if (cursor !== undefined) {
    const decoded = p.cursor.decode(account, cursor);
    if (!Array.isArray(decoded) || decoded.length !== 2 || decoded[0] !== p.sha256(scope) || !positive(decoded[1])
      || decoded[1] >= items.length) return { kind: 'cursor-invalid' } as const;
    offset = decoded[1];
  }
  if (!positive(p.pageSize)) throw new Error('ERRAND_ROSTER_PAGE_SIZE');
  const end = offset + p.pageSize;
  return { kind: 'ok', value: { items: items.slice(offset, end),
    ...(end < items.length ? { nextCursor: p.cursor.encode(account, [p.sha256(scope), end]) } : {}) } } as const;
}
