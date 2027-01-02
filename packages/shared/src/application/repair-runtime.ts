import { parseCommandResult } from '../contracts/result';
import { CURRENT_COMMISSION_POLICY } from '../contracts/commission-policy';
import { parseCnyFen } from '../contracts/money';
import { validateRepairApplicationNote } from '../contracts/request-application-command';
import { createRepairPublicationClient, type RepairPublicationRequest } from './repair-publication-client';
import { createRepairSelectionClient, type RepairSelectionRequest } from './repair-selection-client';
import type { RepairCandidate, RepairDetail } from './repair-detail';
import type { RepairDetailPorts } from './use-repair-detail';
import type { RepairOrdersPorts } from './use-repair-orders';

export interface RepairRuntimePorts {
  readonly createRequestId: () => Promise<string>;
  readonly invoke: (event: { module: string; request: object; expectedAccountId?: string }) => Promise<unknown>;
  readonly storage: {
    read(key: string): unknown;
    save(key: string, value: unknown): void;
    clear(key: string): void;
  };
  readonly namespace: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length > 0;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readCandidate(value: unknown): RepairCandidate | null {
  if (!record(value) || !id(value.applicationId) || !id(value.applicationRevisionId) || !positive(value.applicationVersion)
    || !id(value.name) || typeof value.note !== 'string'
    || typeof value.estimate !== 'string' || (value.estimate && !parseCnyFen(value.estimate).ok)
    || !positive(value.rankAt) || !id(value.appliedAt) || typeof value.edited !== 'boolean'
    || (value.policyId !== undefined && !id(value.policyId))) return null;
  const note = validateRepairApplicationNote(value.note);
  if (!note.ok) return null;
  return {
    applicationId: value.applicationId, applicationRevisionId: value.applicationRevisionId, applicationVersion: value.applicationVersion,
    name: value.name, note: note.value, estimate: value.estimate, rankAt: value.rankAt, appliedAt: value.appliedAt,
    edited: value.edited, policyId: value.policyId,
  };
}

function readDetail(value: unknown, demandId: string, roundId?: string): RepairDetail | null {
  if (!record(value) || value.demandId !== demandId || !id(value.roundId) || !id(value.revisionId)
    || !positive(value.demandVersion) || !positive(value.roundVersion) || !positive(value.timeVersion) || !positive(value.priceVersion)
    || !id(value.title) || !id(value.description) || !id(value.community) || !id(value.category)
    || (value.landmark !== undefined && !id(value.landmark)) || !id(value.publishedAt) || !id(value.start) || !id(value.end)
    || typeof value.owner !== 'boolean' || !Array.isArray(value.candidates) || (!value.owner && value.candidates.length > 1)
    || (roundId ? value.roundId !== roundId || !value.owner : value.owner && value.candidates.length > 0)
    || (value.profileId !== undefined && !id(value.profileId)) || (value.policyId !== undefined && !id(value.policyId))
    || value.rate !== CURRENT_COMMISSION_POLICY.terms.repair.rateBasisPoints / 100) return null;
  const candidates: RepairCandidate[] = [];
  for (const raw of value.candidates) {
    const candidate = readCandidate(raw);
    if (!candidate || candidates.some(row => row.applicationId === candidate.applicationId)) return null;
    candidates.push(candidate);
  }
  return {
    demandId, roundId: value.roundId, revisionId: value.revisionId, demandVersion: value.demandVersion, roundVersion: value.roundVersion,
    timeVersion: value.timeVersion, priceVersion: value.priceVersion, title: value.title, description: value.description,
    community: value.community, category: value.category, landmark: value.landmark, publishedAt: value.publishedAt,
    start: value.start, end: value.end, owner: value.owner, candidates, profileId: value.profileId, policyId: value.policyId, rate: value.rate,
  };
}

export async function openRepairRuntime(ports: RepairRuntimePorts) {
  const { createRequestId } = ports;
  async function query(module: string, operation: string, objectId: string, expectedAccountId?: string) {
    const requestId = await createRequestId();
    const request = { protocolVersion: 1, requestId, objectId, operation, payload: {} };
    const result = parseCommandResult(await ports.invoke({ module, request, ...(expectedAccountId ? { expectedAccountId } : {}) }));
    if (!result.ok || result.value.status !== 'succeeded' || result.value.requestId !== requestId) return null;
    return result.value.value;
  }
  const session = await query('session', 'me', 'me');
  if (!record(session) || !id(session.accountId) || !id(ports.namespace)) throw Error('REPAIR_SESSION_UNAVAILABLE');
  const accountId = session.accountId;
  const scope = JSON.stringify([ports.namespace, accountId]);
  function slot<T>(kind: 'publication' | 'selection') {
    const key = JSON.stringify(['o2o.repair.v1', scope, kind]);
    return {
      read: () => {
        const saved = ports.storage.read(key);
        if (saved === null) return null;
        if (!record(saved) || saved.scope !== scope || saved.kind !== kind || !Object.hasOwn(saved, 'request')) {
          throw Error('REPAIR_INVALID_STORAGE');
        }
        return saved.request;
      },
      save: (request: T) => ports.storage.save(key, { scope, kind, request }),
      clear: () => ports.storage.clear(key),
    };
  }
  const send = (module: string, request: object) => ports.invoke({ module, request, expectedAccountId: accountId });
  const getResult = (request: object) => send('operation', request);
  const publication = createRepairPublicationClient({ createRequestId, storage: slot<RepairPublicationRequest>('publication'),
    transport: { publish: request => send('demand', request), getResult } });
  const selection = createRepairSelectionClient({ createRequestId, storage: slot<RepairSelectionRequest>('selection'),
    transport: {
      application: request => send('application', request), selectApplicant: request => send('trade', request),
      getTrade: request => send('trade', request), getContact: request => send('trade', request), getResult,
    } });
  function detail(demandId?: string, initialTradeId?: string): RepairDetailPorts {
    let roundId: string | undefined;
    return {
      initialTradeId, client: selection,
      async read(action) {
        if (!demandId) return null;
        if (action === 'candidates') {
          if (!roundId) return null;
          return readDetail(await query('application', 'list', roundId, accountId), demandId, roundId);
        }
        roundId = undefined;
        const current = readDetail(await query('demand', 'detail', demandId, accountId), demandId);
        roundId = current?.roundId;
        return current;
      },
    };
  }
  const orders: RepairOrdersPorts = {
    createRequestId, query: send,
    detail: entry => 'tradeId' in entry ? detail(undefined, entry.tradeId) : detail(entry.demandId),
  };
  return { scope, publication, selection, detail, orders };
}

export type RepairRuntime = Awaited<ReturnType<typeof openRepairRuntime>>;
