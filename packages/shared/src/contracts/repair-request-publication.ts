import { validateBeijingServiceTimeRange } from './beijing-service-time-range';
import { parseCommandEnvelope, type CommandEnvelope } from './command';
import { validatePublicImageCount } from './public-image-count';
import {
  parseRepairOtherPublicTextProjection,
  validateRepairOtherPublicText,
  type RepairOtherPublicTextProjection,
} from './repair-other-public-text';

export interface RepairRequestPublicationPayload {
  readonly title: string;
  readonly description: string;
  readonly business: string;
  readonly repairCategory: string;
  readonly community: string;
  readonly landmark?: string;
  readonly imageAssetIds: readonly string[];
  readonly startDateTime: string;
  readonly endDateTime: string;
  readonly privateDetailAddress?: string;
}

export type RepairRequestPublicationCommand = CommandEnvelope<RepairRequestPublicationPayload, 'repair.publish'>;

export interface RepairRequestPublicationPlan {
  readonly command: RepairRequestPublicationCommand;
  readonly publicText: RepairOtherPublicTextProjection;
  readonly imageAssetIds: readonly string[];
  readonly serviceTime: { readonly startDateTime: string; readonly endDateTime: string };
  readonly privateDetailAddress?: string;
  readonly initialStatus: 'open';
  readonly initialVersion: 1;
}

export type ParseRepairRequestPublicationResult =
  | { readonly ok: true; readonly value: RepairRequestPublicationPlan }
  | { readonly ok: false; readonly reason: string };

/** Parse the client command only; authorization, eligibility and atomic persistence remain server duties. */
export function parseRepairRequestPublicationCommand(input: unknown): ParseRepairRequestPublicationResult {
  const envelopeResult = parseCommandEnvelope(input);
  if (!envelopeResult.ok) return { ok: false, reason: `command-${envelopeResult.reason.code}` };
  const envelope = envelopeResult.value;
  if (envelope.operation !== 'repair.publish' || envelope.expectedVersion !== undefined) {
    return { ok: false, reason: 'invalid-operation' };
  }
  if (typeof envelope.payload !== 'object' || envelope.payload === null || Array.isArray(envelope.payload)) {
    return { ok: false, reason: 'invalid-payload' };
  }

  const payload = envelope.payload as Record<string, unknown>;
  const allowedFields = new Set([
    'title', 'description', 'business', 'community', 'landmark', 'imageAssetIds',
    'repairCategory', 'startDateTime', 'endDateTime', 'privateDetailAddress',
  ]);
  if (Object.keys(payload).some((field) => !allowedFields.has(field))) {
    return { ok: false, reason: 'unexpected-payload-field' };
  }

  const publicTextResult = parseRepairOtherPublicTextProjection(payload);
  if (!publicTextResult.ok) return { ok: false, reason: 'invalid-public-text' };
  for (const field of ['title', 'description', 'landmark'] as const) {
    const validation = validateRepairOtherPublicText(field, publicTextResult.value[field]);
    if (!validation.ok) return { ok: false, reason: `invalid-${field}` };
  }
  if (publicTextResult.value.business !== 'repair') return { ok: false, reason: 'invalid-business' };
  if (!Object.hasOwn(payload, 'repairCategory') || typeof payload.repairCategory !== 'string' || payload.repairCategory.trim().length === 0) {
    return { ok: false, reason: 'invalid-repair-category' };
  }

  if (!Object.hasOwn(payload, 'imageAssetIds') || !Array.isArray(payload.imageAssetIds) || !validatePublicImageCount(payload.imageAssetIds.length).ok) {
    return { ok: false, reason: 'invalid-image-assets' };
  }
  const imageAssetIds: string[] = [];
  for (const assetId of payload.imageAssetIds) {
    if (typeof assetId !== 'string' || assetId.trim().length === 0) {
      return { ok: false, reason: 'invalid-image-assets' };
    }
    imageAssetIds.push(assetId);
  }

  const serviceTimeResult = validateBeijingServiceTimeRange({
    startDateTime: Object.hasOwn(payload, 'startDateTime') ? payload.startDateTime : undefined,
    endDateTime: Object.hasOwn(payload, 'endDateTime') ? payload.endDateTime : undefined,
  });
  if (!serviceTimeResult.ok) return { ok: false, reason: `invalid-service-time-${serviceTimeResult.reason}` };

  let privateDetailAddress: string | undefined;
  if (Object.hasOwn(payload, 'privateDetailAddress') && payload.privateDetailAddress !== undefined) {
    if (typeof payload.privateDetailAddress !== 'string') return { ok: false, reason: 'invalid-private-address' };
    privateDetailAddress = payload.privateDetailAddress.trim();
  }

  const command: RepairRequestPublicationCommand = {
    ...envelope,
    operation: 'repair.publish',
    payload: {
      ...publicTextResult.value,
      repairCategory: payload.repairCategory.trim(),
      imageAssetIds,
      startDateTime: serviceTimeResult.startDateTime,
      endDateTime: serviceTimeResult.endDateTime,
      ...(privateDetailAddress === undefined ? {} : { privateDetailAddress }),
    },
  };
  return {
    ok: true,
    value: {
      command,
      publicText: publicTextResult.value,
      imageAssetIds,
      serviceTime: {
        startDateTime: serviceTimeResult.startDateTime,
        endDateTime: serviceTimeResult.endDateTime,
      },
      ...(privateDetailAddress === undefined ? {} : { privateDetailAddress }),
      initialStatus: 'open',
      initialVersion: 1,
    },
  };
}
