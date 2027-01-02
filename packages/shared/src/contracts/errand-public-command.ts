import { copyData } from './repair-public-command';
import { parseCommandEnvelope } from './command';
import { parseErrandRequestPublicationCommand } from './errand-request-publication';
import { parsePrivateAddressBookEntryDraft, createPrivateAddressBookTaskSnapshot, type PrivateAddressBookTaskSnapshot } from './private-address-book';

export interface ErrandPublicPublication {
  readonly requestId: string; readonly operationKey: string;
  readonly communityId: string; readonly categoryId: string;
  readonly form: Readonly<Record<string, unknown>>;
  readonly purchaseDetail?: unknown; readonly estimatedGoodsYuan?: unknown;
  readonly addresses: { readonly destination: PrivateAddressBookTaskSnapshot; readonly pickup?: PrivateAddressBookTaskSnapshot };
}

/** Decode the public F04 shape through the existing publication contract. */
export function parseErrandPublicPublication(input: unknown): ErrandPublicPublication | null {
  try {
    const envelope = parseCommandEnvelope(copyData(input));
    if (!envelope.ok) return null;
    const e = envelope.value, p = e.payload;
    if (e.operation !== 'publish' || e.objectId !== 'me' || e.expectedVersion !== undefined || !record(p)
      || !only(p, ['form', 'privateData']) || !record(p.form) || !record(p.privateData)) return null;
    const f = p.form, d = p.privateData;
    if (f.kind !== '跑腿' || !only(f, ['kind', 'title', 'description', 'communityId', 'categoryId', 'landmark', 'imageIds', 'time', 'serviceFeeYuan'])
      || !id(f.communityId) || !id(f.categoryId) || !record(f.time) || !only(f.time, ['startDateTime', 'endDateTime'])
      || !Array.isArray(f.imageIds ?? []) || (f.imageIds !== undefined && (f.imageIds as unknown[]).length !== 0)
      || !only(d, ['pickup', 'destination', 'purchaseDetail', 'estimatedGoodsYuan', 'attachmentIds'])
      || (d.attachmentIds !== undefined && (!Array.isArray(d.attachmentIds) || d.attachmentIds.length !== 0))) return null;
    const destination = parsePrivateAddressBookEntryDraft(d.destination);
    const pickup = d.pickup === undefined ? undefined : parsePrivateAddressBookEntryDraft(d.pickup);
    if (!destination.ok || (pickup && !pickup.ok)) return null;
    const dest = createPrivateAddressBookTaskSnapshot(destination.value);
    const pick = pickup?.ok ? createPrivateAddressBookTaskSnapshot(pickup.value) : undefined;
    return { requestId: e.requestId, operationKey: e.operationKey, communityId: f.communityId,
      categoryId: f.categoryId, form: { title: f.title, description: f.description, landmark: f.landmark,
        serviceFeeYuan: f.serviceFeeYuan, startDateTime: f.time.startDateTime, endDateTime: f.time.endDateTime },
      purchaseDetail: d.purchaseDetail, estimatedGoodsYuan: d.estimatedGoodsYuan,
      addresses: { destination: dest, ...(pick ? { pickup: pick } : {}) } };
  } catch { return null; }
}
/** Resolve the category first, then validate its task-specific private fields. */
export function buildErrandPublication(publication: ErrandPublicPublication, demandId: string, key: string, community: string, taskType: string) {
  const { form: f, addresses: { destination: dest, pickup: pick } } = publication;
  return parseErrandRequestPublicationCommand({ protocolVersion: 1, requestId: publication.requestId, objectId: demandId,
    operationKey: key, operation: 'errand.publish', payload: {
      title: f.title, description: f.description, taskType, community,
      ...(f.landmark === undefined ? {} : { landmark: f.landmark }), serviceFeeYuan: f.serviceFeeYuan,
      startDateTime: f.startDateTime, endDateTime: f.endDateTime, attachmentAssetIds: [],
      deliveryAddress: dest.detailAddress, ...(pick ? { pickupAddress: pick.detailAddress } : {}),
      ...(publication.purchaseDetail === undefined ? {} : { purchaseDescription: publication.purchaseDetail }),
      ...(publication.estimatedGoodsYuan === undefined ? {} : { goodsEstimateYuan: publication.estimatedGoodsYuan }),
      contactName: dest.contact, recipientPhone: dest.phone,
    } });
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function only(v: Record<string, unknown>, keys: readonly string[]) { return Object.keys(v).every(k => keys.includes(k)); }
