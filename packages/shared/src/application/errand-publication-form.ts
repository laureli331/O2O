import { ERRAND_TASK_TYPES, parseErrandRequestPublicationCommand } from '../contracts/errand-request-publication';

export const EMPTY_ERRAND_PUBLICATION_DRAFT = {
  taskType: '', title: '', description: '', community: '', landmark: '', serviceFeeYuan: '',
  startDate: '', startTime: '', endDate: '', endTime: '', purchaseDescription: '', goodsEstimateYuan: '',
  pickupAddress: '', deliveryAddress: '', contactName: '', recipientPhone: '', pickupCode: '',
} as const;

export type ErrandPublicationDraft = { [Field in keyof typeof EMPTY_ERRAND_PUBLICATION_DRAFT]: string };

export function errandPublicationFields(taskType: string) {
  const isPurchase = taskType === ERRAND_TASK_TYPES[1];
  return { purchase: isPurchase, pickup: !isPurchase };
}

export function reviewErrandPublicationDraft(draft: ErrandPublicationDraft, communities: readonly string[]) {
  if (!communities.includes(draft.community)) return { ok: false, reason: 'invalid-community' } as const;
  const fields = errandPublicationFields(draft.taskType);
  return parseErrandRequestPublicationCommand({
    protocolVersion: 1, requestId: 'review', objectId: 'review', operationKey: 'review', operation: 'errand.publish',
    payload: {
      taskType: draft.taskType, title: draft.title, description: draft.description, community: draft.community,
      serviceFeeYuan: draft.serviceFeeYuan, attachmentAssetIds: [], deliveryAddress: draft.deliveryAddress,
      startDateTime: `${draft.startDate}T${draft.startTime}`, endDateTime: `${draft.endDate}T${draft.endTime}`,
      ...(fields.purchase ? { purchaseDescription: draft.purchaseDescription, goodsEstimateYuan: draft.goodsEstimateYuan }
        : { pickupAddress: draft.pickupAddress }),
      ...(draft.landmark.trim() ? { landmark: draft.landmark } : {}),
      ...(draft.contactName.trim() ? { contactName: draft.contactName } : {}),
      ...(draft.recipientPhone.trim() ? { recipientPhone: draft.recipientPhone } : {}),
      ...(draft.pickupCode.trim() ? { pickupCode: draft.pickupCode } : {}),
    },
  });
}

export function readErrandPublicationCommunities(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim()))];
  } catch {
    return [];
  }
}
