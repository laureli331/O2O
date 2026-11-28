import { parseCommandEnvelope, type CommandEnvelope } from './command';
import { validateErrandAttachmentCount } from './errand-attachment-count';
import { parseErrandServiceFee } from './errand-service-fee';
import { validateBeijingServiceTimeRange } from './beijing-service-time-range';
import { validateRepairOtherPublicText } from './repair-other-public-text';
import { validatePrivateAddressBookPhone } from './private-address-book';

export const ERRAND_TASK_TYPES = [
  '取送物品',
  '代买日用品/菜/饭',
  '代打印送达',
  '洗护/维修物品取送',
] as const;

export type ErrandTaskType = (typeof ERRAND_TASK_TYPES)[number];

export interface ErrandRequestPublicationPayload {
  readonly title: string;
  readonly description: string;
  readonly taskType: ErrandTaskType;
  readonly community: string;
  readonly landmark?: string;
  readonly serviceFeeYuan: string;
  readonly startDateTime: string;
  readonly endDateTime: string;
  readonly attachmentAssetIds: readonly string[];
  readonly deliveryAddress: string;
  readonly pickupAddress?: string;
  readonly purchaseDescription?: string;
  readonly goodsEstimateYuan?: string;
  readonly contactName?: string;
  readonly recipientPhone?: string;
  readonly pickupCode?: string;
}

export type ErrandRequestPublicationCommand = CommandEnvelope<ErrandRequestPublicationPayload, 'errand.publish'>;

export interface ErrandRequestPublicationPlan {
  readonly command: ErrandRequestPublicationCommand;
  readonly publicProjection: {
    readonly title: string;
    readonly description: string;
    readonly taskType: ErrandTaskType;
    readonly community: string;
    readonly landmark?: string;
    readonly serviceFeeFen: number;
    readonly startDateTime: string;
    readonly endDateTime: string;
    readonly purchaseDescription?: string;
    readonly goodsEstimateFen?: number;
  };
  readonly privateProjection: {
    readonly attachmentAssetIds: readonly string[];
    readonly deliveryAddress: string;
    readonly pickupAddress?: string;
    readonly contactName?: string;
    readonly recipientPhone?: string;
    readonly pickupCode?: string;
  };
  readonly initialStatus: 'open';
  readonly initialVersion: 1;
}

export type ParseErrandRequestPublicationResult =
  | { readonly ok: true; readonly value: ErrandRequestPublicationPlan }
  | { readonly ok: false; readonly reason: string };

const REQUIRED_PUBLIC_TEXT_LIMITS = { title: 30, description: 1_000 } as const;
const REQUIRED_FIELDS = [
  'title', 'description', 'taskType', 'community', 'serviceFeeYuan', 'startDateTime', 'endDateTime',
  'attachmentAssetIds', 'deliveryAddress',
] as const;
const OPTIONAL_FIELDS = [
  'landmark', 'pickupAddress', 'purchaseDescription', 'goodsEstimateYuan', 'contactName', 'recipientPhone', 'pickupCode',
] as const;
const BUY_TASK: ErrandTaskType = '代买日用品/菜/饭';

function trimmedRequiredText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Parses client-supplied publication data; identity, eligibility and atomic persistence remain server duties. */
export function parseErrandRequestPublicationCommand(input: unknown): ParseErrandRequestPublicationResult {
  const envelopeResult = parseCommandEnvelope(input);
  if (!envelopeResult.ok) return { ok: false, reason: `command-${envelopeResult.reason.code}` };
  const envelope = envelopeResult.value;
  if (envelope.operation !== 'errand.publish' || envelope.expectedVersion !== undefined) {
    return { ok: false, reason: 'invalid-operation' };
  }
  if (typeof envelope.payload !== 'object' || envelope.payload === null || Array.isArray(envelope.payload)) {
    return { ok: false, reason: 'invalid-payload' };
  }

  const source = envelope.payload as Record<string, unknown>;
  const allowedFields = new Set<string>([...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
  if (Object.keys(source).some((field) => !allowedFields.has(field))) return { ok: false, reason: 'unexpected-payload-field' };
  if (REQUIRED_FIELDS.some((field) => !Object.prototype.hasOwnProperty.call(source, field))) return { ok: false, reason: 'missing-payload-field' };

  const title = validateRepairOtherPublicText('title', source.title);
  if (!title.ok || title.characterCount > REQUIRED_PUBLIC_TEXT_LIMITS.title) return { ok: false, reason: 'invalid-title' };
  const description = validateRepairOtherPublicText('description', source.description);
  if (!description.ok || description.characterCount > REQUIRED_PUBLIC_TEXT_LIMITS.description) return { ok: false, reason: 'invalid-description' };
  const community = trimmedRequiredText(source.community);
  if (community === undefined) return { ok: false, reason: 'invalid-community' };
  if (typeof source.taskType !== 'string' || !ERRAND_TASK_TYPES.includes(source.taskType as ErrandTaskType)) {
    return { ok: false, reason: 'invalid-task-type' };
  }
  const taskType = source.taskType as ErrandTaskType;
  const isBuy = taskType === BUY_TASK;

  const serviceFee = parseErrandServiceFee(source.serviceFeeYuan);
  if (!serviceFee.ok) return { ok: false, reason: 'invalid-service-fee' };
  const serviceTime = validateBeijingServiceTimeRange({ startDateTime: source.startDateTime, endDateTime: source.endDateTime });
  if (!serviceTime.ok) return { ok: false, reason: `invalid-service-time-${serviceTime.reason}` };
  if (!Array.isArray(source.attachmentAssetIds) || !validateErrandAttachmentCount(source.attachmentAssetIds.length).ok) {
    return { ok: false, reason: 'invalid-attachments' };
  }
  const attachmentAssetIds: string[] = [];
  for (const assetId of source.attachmentAssetIds) {
    const normalized = trimmedRequiredText(assetId);
    if (normalized === undefined) return { ok: false, reason: 'invalid-attachments' };
    attachmentAssetIds.push(normalized);
  }

  const deliveryAddress = trimmedRequiredText(source.deliveryAddress);
  if (deliveryAddress === undefined) return { ok: false, reason: 'invalid-delivery-address' };
  const hasPickupAddress = Object.prototype.hasOwnProperty.call(source, 'pickupAddress');
  const pickupAddress = hasPickupAddress ? trimmedRequiredText(source.pickupAddress) : undefined;
  if (hasPickupAddress && pickupAddress === undefined) return { ok: false, reason: 'invalid-pickup-address' };
  if ((isBuy && pickupAddress !== undefined) || (!isBuy && pickupAddress === undefined)) {
    return { ok: false, reason: 'invalid-pickup-address' };
  }
  const hasPurchaseDescription = Object.prototype.hasOwnProperty.call(source, 'purchaseDescription');
  const purchaseDescription = hasPurchaseDescription ? trimmedRequiredText(source.purchaseDescription) : undefined;
  if (hasPurchaseDescription && purchaseDescription === undefined) return { ok: false, reason: 'invalid-purchase-description' };
  const hasGoodsEstimate = Object.prototype.hasOwnProperty.call(source, 'goodsEstimateYuan');
  const goodsEstimate = hasGoodsEstimate ? parseErrandServiceFee(source.goodsEstimateYuan) : undefined;
  if (hasGoodsEstimate && !goodsEstimate?.ok) return { ok: false, reason: 'invalid-goods-estimate' };
  if (isBuy && (purchaseDescription === undefined || goodsEstimate === undefined || !goodsEstimate.ok)) {
    return { ok: false, reason: 'invalid-purchase-details' };
  }
  if (!isBuy && (purchaseDescription !== undefined || goodsEstimate !== undefined)) {
    return { ok: false, reason: 'unexpected-purchase-details' };
  }

  const rawLandmark = Object.hasOwn(source, 'landmark') ? source.landmark : undefined;
  const landmark = rawLandmark === undefined ? undefined : typeof rawLandmark === 'string' ? rawLandmark.trim() : null;
  if (landmark === null || (landmark !== undefined && Array.from(landmark).length > 50)) return { ok: false, reason: 'invalid-landmark' };
  const hasContactName = Object.prototype.hasOwnProperty.call(source, 'contactName');
  const contactName = hasContactName ? trimmedRequiredText(source.contactName) : undefined;
  const hasRecipientPhone = Object.prototype.hasOwnProperty.call(source, 'recipientPhone');
  const recipientPhone = hasRecipientPhone ? source.recipientPhone : undefined;
  const phoneResult = hasRecipientPhone ? validatePrivateAddressBookPhone(recipientPhone) : undefined;
  const hasPickupCode = Object.prototype.hasOwnProperty.call(source, 'pickupCode');
  const pickupCode = hasPickupCode ? trimmedRequiredText(source.pickupCode) : undefined;
  if ((hasContactName && contactName === undefined)
    || (hasRecipientPhone && !phoneResult?.ok)
    || (hasPickupCode && pickupCode === undefined)) return { ok: false, reason: 'invalid-private-field' };

  const payload: ErrandRequestPublicationPayload = {
    title: title.value,
    description: description.value,
    taskType,
    community,
    ...(landmark === undefined ? {} : { landmark }),
    serviceFeeYuan: source.serviceFeeYuan as string,
    startDateTime: serviceTime.startDateTime,
    endDateTime: serviceTime.endDateTime,
    attachmentAssetIds,
    deliveryAddress,
    ...(pickupAddress === undefined ? {} : { pickupAddress }),
    ...(purchaseDescription === undefined ? {} : { purchaseDescription }),
    ...(goodsEstimate?.ok ? { goodsEstimateYuan: source.goodsEstimateYuan as string } : {}),
    ...(contactName === undefined ? {} : { contactName }),
    ...(phoneResult?.ok ? { recipientPhone: phoneResult.value } : {}),
    ...(pickupCode === undefined ? {} : { pickupCode }),
  };
  return {
    ok: true,
    value: {
      command: { ...envelope, operation: 'errand.publish', payload },
      publicProjection: {
        title: title.value,
        description: description.value,
        taskType,
        community,
        ...(landmark === undefined ? {} : { landmark }),
        serviceFeeFen: serviceFee.valueFen,
        startDateTime: serviceTime.startDateTime,
        endDateTime: serviceTime.endDateTime,
        ...(purchaseDescription === undefined ? {} : { purchaseDescription }),
        ...(goodsEstimate?.ok ? { goodsEstimateFen: goodsEstimate.valueFen } : {}),
      },
      privateProjection: {
        attachmentAssetIds,
        deliveryAddress,
        ...(pickupAddress === undefined ? {} : { pickupAddress }),
        ...(contactName === undefined ? {} : { contactName }),
        ...(phoneResult?.ok ? { recipientPhone: phoneResult.value } : {}),
        ...(pickupCode === undefined ? {} : { pickupCode }),
      },
      initialStatus: 'open',
      initialVersion: 1,
    },
  };
}
