import { validateBeijingServiceTimeRange } from '../contracts/beijing-service-time-range';
import { createRepairCommandClient, type RepairCommandPorts, type RepairCommandResult } from './repair-command-client';
import { validateRepairOtherPublicText } from '../contracts/repair-other-public-text';
import { parseRepairPublicCommand, type RepairPublicForm } from '../contracts/repair-public-command';

export type { RepairPublicForm };

export const EMPTY_REPAIR_PUBLICATION_DRAFT = {
  title: '', description: '', landmark: '', communityId: '', categoryId: '',
  startDate: '', startTime: '', endDate: '', endTime: '',
} as const;

export type RepairPublicationDraft = { [Field in keyof typeof EMPTY_REPAIR_PUBLICATION_DRAFT]: string };

interface RepairPublicationCatalogOption {
  readonly id: string;
  readonly label: string;
}

export interface RepairPublicationCatalog {
  readonly communities: readonly RepairPublicationCatalogOption[];
  readonly categories: readonly RepairPublicationCatalogOption[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function catalogOptions(input: unknown): RepairPublicationCatalogOption[] | null {
  if (!Array.isArray(input)) return null;
  const options: RepairPublicationCatalogOption[] = [];
  const seen = new Set<string>();
  for (const option of input) {
    if (!record(option) || !Object.hasOwn(option, 'id') || !Object.hasOwn(option, 'label')
      || !id(option.id) || !id(option.label) || seen.has(option.id)) return null;
    seen.add(option.id);
    options.push({ id: option.id, label: option.label });
  }
  return options;
}

export function parseRepairPublicationCatalog(raw: unknown): RepairPublicationCatalog {
  try {
    if (record(raw) && Object.hasOwn(raw, 'communities') && Object.hasOwn(raw, 'categories')) {
      const communities = catalogOptions(raw.communities);
      const categories = catalogOptions(raw.categories);
      if (communities && categories) return { communities, categories };
    }
  } catch {
    // An unreadable catalog cannot supply selectable values.
  }
  return { communities: [], categories: [] };
}

export function reviewRepairPublicationDraft(draft: RepairPublicationDraft, catalog: RepairPublicationCatalog) {
  const community = catalog.communities.find((option) => option.id === draft.communityId);
  const category = catalog.categories.find((option) => option.id === draft.categoryId);
  const title = validateRepairOtherPublicText('title', draft.title);
  const description = validateRepairOtherPublicText('description', draft.description);
  const landmark = validateRepairOtherPublicText('landmark', draft.landmark);
  const time = validateBeijingServiceTimeRange({
    startDateTime: `${draft.startDate}T${draft.startTime}`, endDateTime: `${draft.endDate}T${draft.endTime}`,
  });
  if (!community || !category || !title.ok || !description.ok || !landmark.ok || !time.ok) {
    const reasons = [
      !title.ok && 'invalid-title', !category && 'invalid-category', !community && 'invalid-community',
      !landmark.ok && 'invalid-landmark', !description.ok && 'invalid-description', !time.ok && 'invalid-time',
    ] as const;
    return { ok: false, reasons: reasons.filter(reason => reason !== false) } as const;
  }
  const form: RepairPublicForm = {
    kind: '维修', title: title.value, description: description.value,
    communityId: community.id, categoryId: category.id,
    ...(landmark.value ? { landmark: landmark.value } : {}),
    imageIds: [], time: { startDateTime: time.startDateTime, endDateTime: time.endDateTime },
  };
  return { ok: true, value: { form, communityLabel: community.label, categoryLabel: category.label } } as const;
}

export interface RepairPublicationRequest {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly objectId: 'me';
  readonly operation: 'publish';
  readonly operationKey: string;
  readonly payload: { readonly form: RepairPublicForm };
}

export interface RepairPublicationClientPorts extends RepairCommandPorts<RepairPublicationRequest> {
  readonly transport: RepairCommandPorts<RepairPublicationRequest>['transport'] & {
    readonly publish: (request: RepairPublicationRequest) => Promise<unknown>;
  };
}

export interface RepairPublicationReceipt {
  readonly demandId: string;
  readonly version: number;
  readonly revisionId: string;
  readonly roundId: string;
  readonly roundVersion: number;
  readonly state: 'open';
}

export type RepairPublicationClientResult = RepairCommandResult<RepairPublicationReceipt>;

function parseRequest(input: unknown): RepairPublicationRequest | null {
  const parsed = parseRepairPublicCommand(input);
  if (parsed?.operation !== 'demand.publish' || parsed.payload.privateData !== undefined
    || parsed.objectId !== 'me' || !id(parsed.operationKey)) return null;
  return {
    protocolVersion: 1, requestId: parsed.requestId, objectId: 'me', operation: 'publish',
    operationKey: parsed.operationKey, payload: { form: parsed.payload.form },
  };
}

function positiveVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function publicationReceipt(_: RepairPublicationRequest, value: unknown): RepairPublicationReceipt | null {
  if (!record(value) || !id(value.demandId) || !positiveVersion(value.version) || !id(value.revisionId)
    || !id(value.roundId) || !positiveVersion(value.roundVersion) || value.state !== 'open') return null;
  const { demandId, version, revisionId, roundId, roundVersion, state } = value;
  return { demandId, version, revisionId, roundId, roundVersion, state };
}

export function createRepairPublicationClient(ports: RepairPublicationClientPorts) {
  const client = createRepairCommandClient(ports, parseRequest, ports.transport.publish, () => 'demand', publicationReceipt);
  return {
    readPending: client.readPending,
    getResult: client.getResult,
    submit: (form: RepairPublicForm) => client.submit(requestId => ({
      protocolVersion: 1, requestId, objectId: 'me', operation: 'publish',
      operationKey: requestId, payload: { form },
    })),
  };
}

export type RepairPublicationClient = ReturnType<typeof createRepairPublicationClient>;
