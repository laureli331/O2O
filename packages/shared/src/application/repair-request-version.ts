import type { RepairRequestPublicationPlan } from '../contracts/repair-request-publication';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { validateRepairOtherPublicText } from '../contracts/repair-other-public-text';
import { validatePublicImageCount } from '../contracts/public-image-count';

/** Facts must come from the trusted catalog, media and review services. */
export interface TrustedRepairPublicationFacts {
  readonly communityId: string;
  readonly categoryId: string;
  readonly approvedImageIds: readonly string[];
  readonly reviewState: 'approved';
}

export interface RepairVersionPorts<T> {
  readonly resolvePublicationFacts: (tx: T, accountId: string, plan: RepairRequestPublicationPlan) => Promise<unknown>;
  readonly createRevision: (tx: T, id: string, row: object) => Promise<void>;
  readonly createRound: (tx: T, id: string, row: object) => Promise<void>;
  readonly readRevision: (tx: T, id: string) => Promise<unknown>;
  readonly readRound: (tx: T, id: string) => Promise<unknown>;
}

export function repairVersionId(kind: 'revision' | 'round', demandId: string, number: number, sha256: IdempotencySha256Utf8Hex) {
  const digest = sha256(JSON.stringify(['o2o.repair', kind, demandId, number]));
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('REPAIR_INVALID_VERSION_ID');
  return digest;
}

export function verifiedRepairFacts(value: unknown, requestedImages: readonly string[]): TrustedRepairPublicationFacts {
  if (!record(value) || !id(value.communityId) || !id(value.categoryId) || value.reviewState !== 'approved'
    || !Array.isArray(value.approvedImageIds) || value.approvedImageIds.length !== requestedImages.length
    || value.approvedImageIds.some((item, index) => !id(item) || item !== requestedImages[index])
    || new Set(value.approvedImageIds).size !== requestedImages.length) throw new Error('REPAIR_UNVERIFIED_REFERENCES');
  return { communityId: value.communityId, categoryId: value.categoryId, approvedImageIds: [...requestedImages], reviewState: 'approved' };
}

/** Validate the linked, current version and round before exposing or accepting terms. */
export async function readCurrentRepairVersion<T>(tx: T, demand: unknown, ports: Pick<RepairVersionPorts<T>, 'readRevision' | 'readRound'>) {
  if (!record(demand) || demand.kind !== 'repair' || !id(demand._id) || !id(demand.activeRevisionId)
    || !id(demand.currentRoundId) || !positive(demand.round) || !positive(demand.timeVersion)) return null;
  const revision = await ports.readRevision(tx, demand.activeRevisionId);
  const round = await ports.readRound(tx, demand.currentRoundId);
  if (!record(revision) || !record(round) || revision._id !== demand.activeRevisionId || revision.demandId !== demand._id
    || !positive(revision.revision) || !positive(revision.version) || revision.reviewState !== 'approved' || revision.timeVersion !== demand.timeVersion
    || !positive(revision.priceVersion) || !id(revision.communityId) || !id(revision.categoryId)
    || !validateRepairOtherPublicText('title', revision.title).ok || !validateRepairOtherPublicText('description', revision.description).ok
    || !validateRepairOtherPublicText('landmark', revision.landmark).ok || !Array.isArray(revision.imageIds)
    || !validatePublicImageCount(revision.imageIds.length).ok || revision.imageIds.some((item) => !id(item))
    || new Set(revision.imageIds).size !== revision.imageIds.length || !positive(revision.startAt) || !positive(revision.dueAt)
    || revision.dueAt <= revision.startAt || revision.startAt !== demand.serviceStartsAtEpochMs || revision.dueAt !== demand.serviceExpiresAtEpochMs
    || round._id !== demand.currentRoundId || !positive(round.version) || round.version >= Number.MAX_SAFE_INTEGER
    || round.demandId !== demand._id || round.revisionId !== revision._id
    || round.roundNo !== demand.round || round.state !== 'open') return null;
  return { revision, round };
}

export function publicRepairRevision(revision: Record<string, unknown>) {
  const title = validateRepairOtherPublicText('title', revision.title);
  const description = validateRepairOtherPublicText('description', revision.description);
  const landmark = validateRepairOtherPublicText('landmark', revision.landmark);
  if (revision.reviewState !== 'approved' || !title.ok || !description.ok || !landmark.ok || !id(revision.communityId)
    || !id(revision.categoryId) || !Array.isArray(revision.imageIds) || !validatePublicImageCount(revision.imageIds.length).ok
    || revision.imageIds.some((item) => !id(item)) || !positive(revision.startAt) || !positive(revision.dueAt)
    || revision.dueAt <= revision.startAt || !positive(revision.timeVersion) || !positive(revision.priceVersion)) return null;
  return { title: title.value, description: description.value, communityId: revision.communityId,
    categoryId: revision.categoryId, ...(revision.landmark === undefined ? {} : { landmark: landmark.value }), imageIds: [...revision.imageIds],
    startAt: revision.startAt, dueAt: revision.dueAt, timeVersion: revision.timeVersion, priceVersion: revision.priceVersion };
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
