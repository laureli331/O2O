import { parseCommandEnvelope } from './command';
import { parseOperationResultQuery } from './operation-result-query';
import { copyData } from './repair-public-command';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const score = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5;

export function parseErrandRating(input: unknown, requested: 'submit' | 'edit' = 'submit') {
  try {
    const data = copyData(input);
    if (!record(data)) return null;
    if (data.operation === 'eligibility') {
      if (Object.keys(data).some(k => !['protocolVersion','requestId','objectId','operation','payload'].includes(k))
        || data.protocolVersion !== 1 || !id(data.requestId) || !id(data.objectId)
        || !record(data.payload) || Object.keys(data.payload).length) return null;
      return { kind: 'eligibility', requestId: data.requestId, objectId: data.objectId } as const;
    }
    const parsed = parseCommandEnvelope(data);
    if (!parsed.ok) return null;
    const c = parsed.value;
    if (c.operation !== requested || !id(c.requestId) || !id(c.objectId)
      || typeof c.expectedVersion !== 'number' || !Number.isSafeInteger(c.expectedVersion) || c.expectedVersion < 1
      || !record(c.payload) || Object.keys(c.payload).some(k => k !== 'rating') || !record(c.payload.rating)) return null;
    const r = c.payload.rating;
    if (Object.keys(r).some(k => !['attitude','efficiency','communication','body','imageIds'].includes(k))
      || !score(r.attitude) || !score(r.efficiency) || !score(r.communication)
      || (r.body !== undefined && (typeof r.body !== 'string' || [...r.body].length < 1 || [...r.body].length > 300 || !r.body.trim()))
      || (r.imageIds !== undefined && (!Array.isArray(r.imageIds) || r.imageIds.length > 3
        || !r.imageIds.every(id) || new Set(r.imageIds).size !== r.imageIds.length))) return null;
    return { kind: requested, requestId: c.requestId, objectId: c.objectId, operationKey: c.operationKey,
      expectedVersion: c.expectedVersion, rating: { attitude: r.attitude, efficiency: r.efficiency,
        communication: r.communication, ...(typeof r.body === 'string' ? { body: r.body } : {}),
        imageIds: Array.isArray(r.imageIds) ? r.imageIds as string[] : [] } } as const;
  } catch { return null; }
}

export function parseErrandRatingLookup(input: unknown) {
  const q = parseOperationResultQuery(input);
  return q && q.payload.module === 'rating' && ['submit', 'edit', 'reply'].includes(q.payload.originalOperation) ? q : null;
}
