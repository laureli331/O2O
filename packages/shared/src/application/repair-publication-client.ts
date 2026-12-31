import { validateBeijingServiceTimeRange } from '../contracts/beijing-service-time-range';
import type { OperationResultQuery } from '../contracts/operation-result-query';
import { validateRepairOtherPublicText } from '../contracts/repair-other-public-text';
import { parseRepairPublicCommand, type RepairPublicForm } from '../contracts/repair-public-command';
import { parseCommandResult, type CommandResult } from '../contracts/result';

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

export interface RepairPublicationClientPorts {
  readonly createRequestId: () => string | Promise<string>;
  readonly storage: {
    /** Use the active subject's storage namespace. Only an absent record returns null. */
    readonly read: () => unknown;
    readonly save: (request: RepairPublicationRequest) => void;
    readonly clear: () => void;
  };
  readonly transport: {
    readonly publish: (request: RepairPublicationRequest) => Promise<unknown>;
    readonly getResult: (query: OperationResultQuery) => Promise<unknown>;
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

export type RepairPublicationClientResult = CommandResult<RepairPublicationReceipt>
  | { readonly status: 'no-pending' | 'invalid-form' | 'storage-unavailable' | 'busy' };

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

function publicationResult(raw: unknown, requestId: string): CommandResult<RepairPublicationReceipt> {
  const parsed = parseCommandResult(raw);
  if (parsed.ok && parsed.value.requestId === requestId) {
    const result = parsed.value;
    if (result.status !== 'succeeded') return result;
    const value = result.value;
    if (record(value) && id(value.demandId) && positiveVersion(value.version) && id(value.revisionId)
      && id(value.roundId) && positiveVersion(value.roundVersion) && value.state === 'open') {
      const { demandId, version, revisionId, roundId, roundVersion, state } = value;
      return { status: 'succeeded', requestId, value: { demandId, version, revisionId, roundId, roundVersion, state } };
    }
  }
  return { status: 'unknown', requestId };
}

export function createRepairPublicationClient(ports: RepairPublicationClientPorts) {
  let busy = false;

  function readPending() {
    try {
      const raw = ports.storage.read();
      if (raw === null) return { status: 'none' } as const;
      const request = parseRequest(raw);
      if (request) return { status: 'pending', request } as const;
    } catch {
      // Preserve unreadable evidence and block new submissions.
    }
    return { status: 'storage-unavailable' } as const;
  }

  function finish(request: RepairPublicationRequest, result: CommandResult<RepairPublicationReceipt>): RepairPublicationClientResult {
    try {
      const current = readPending();
      if (current.status === 'storage-unavailable') return current;
      if (current.status === 'pending' && current.request.requestId === request.requestId
        && current.request.operationKey === request.operationKey) ports.storage.clear();
      return result;
    } catch {
      return { status: 'storage-unavailable' };
    }
  }

  async function submit(form: RepairPublicForm): Promise<RepairPublicationClientResult> {
    if (busy) return { status: 'busy' };
    const pending = readPending();
    if (pending.status === 'storage-unavailable') return pending;
    if (pending.status === 'pending') return { status: 'unknown', requestId: pending.request.requestId };
    busy = true;
    try {
      const requestId = await ports.createRequestId();
      const request = parseRequest({
        protocolVersion: 1, requestId, objectId: 'me', operation: 'publish',
        operationKey: requestId, payload: { form },
      });
      if (!request) return { status: 'invalid-form' };
      const current = readPending();
      if (current.status === 'storage-unavailable') return current;
      if (current.status === 'pending') return { status: 'unknown', requestId: current.request.requestId };
      try {
        ports.storage.save(request);
      } catch {
        return { status: 'storage-unavailable' };
      }
      try {
        const result = publicationResult(await ports.transport.publish(request), requestId);
        return result.status === 'succeeded' || result.status === 'rejected' ? finish(request, result) : result;
      } catch {
        return { status: 'unknown', requestId };
      }
    } catch {
      return { status: 'invalid-form' };
    } finally {
      busy = false;
    }
  }

  async function getResult(): Promise<RepairPublicationClientResult> {
    if (busy) return { status: 'busy' };
    const pending = readPending();
    if (pending.status === 'storage-unavailable') return pending;
    if (pending.status === 'none') return { status: 'no-pending' };
    const { request } = pending;
    const unknown: CommandResult<RepairPublicationReceipt> = { status: 'unknown', requestId: request.requestId };
    busy = true;
    try {
      const requestId = await ports.createRequestId();
      if (!id(requestId) || requestId === request.requestId) return unknown;
      const reply = parseCommandResult(await ports.transport.getResult({
        protocolVersion: 1, requestId, objectId: request.objectId, operation: 'getResult',
        payload: { module: 'demand', originalOperation: request.operation, originalOperationKey: request.operationKey },
      }));
      if (!reply.ok || reply.value.requestId !== requestId || reply.value.status !== 'succeeded'
        || !record(reply.value.value) || !Object.hasOwn(reply.value.value, 'original')) return unknown;
      const result = publicationResult(reply.value.value.original, request.requestId);
      return result.status === 'succeeded' ? finish(request, result) : unknown;
    } catch {
      return unknown;
    } finally {
      busy = false;
    }
  }

  return { readPending, submit, getResult };
}

export type RepairPublicationClient = ReturnType<typeof createRepairPublicationClient>;
