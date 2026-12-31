import type { OperationResultQuery } from '../contracts/operation-result-query';
import { parseCommandResult, type CommandResult } from '../contracts/result';

type Request = {
  readonly requestId: string;
  readonly objectId: string;
  readonly operation: string;
  readonly operationKey: string;
};

export interface RepairCommandPorts<T extends Request> {
  readonly createRequestId: () => string | Promise<string>;
  readonly storage: {
    /** The caller binds this slot to one verified subject. Only absence returns null. */
    readonly read: () => unknown;
    readonly save: (request: T) => void;
    readonly clear: () => void;
  };
  readonly transport: {
    readonly getResult: (query: OperationResultQuery) => Promise<unknown>;
  };
}

export type RepairCommandResult<V> = CommandResult<V>
  | { readonly status: 'no-pending' | 'invalid-form' | 'storage-unavailable' | 'busy' };

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createRepairCommandClient<T extends Request, V>(
  ports: RepairCommandPorts<T>,
  parseRequest: (input: unknown) => T | null,
  send: (request: T) => Promise<unknown>,
  moduleFor: (request: T) => OperationResultQuery['payload']['module'],
  project: (request: T, value: unknown) => V | null,
) {
  function resultFor(raw: unknown, request: T): CommandResult<V> {
    const parsed = parseCommandResult(raw);
    if (parsed.ok && parsed.value.requestId === request.requestId) {
      if (parsed.value.status !== 'succeeded') return parsed.value;
      const value = project(request, parsed.value.value);
      if (value !== null) return { status: 'succeeded', requestId: request.requestId, value };
    }
    return { status: 'unknown', requestId: request.requestId };
  }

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

  function finish(request: T, result: CommandResult<V>): RepairCommandResult<V> {
    try {
      const current = readPending();
      if (current.status === 'storage-unavailable') return current;
      if (current.status === 'pending' && JSON.stringify(current.request) === JSON.stringify(request)) {
        ports.storage.clear();
        if (readPending().status !== 'none') return { status: 'storage-unavailable' };
      }
      return result;
    } catch {
      return { status: 'storage-unavailable' };
    }
  }

  async function submit(build: (requestId: string) => unknown): Promise<RepairCommandResult<V>> {
    if (busy) return { status: 'busy' };
    const pending = readPending();
    if (pending.status === 'storage-unavailable') return pending;
    if (pending.status === 'pending') return { status: 'unknown', requestId: pending.request.requestId };
    busy = true;
    try {
      const requestId = await ports.createRequestId();
      const request = parseRequest(build(requestId));
      if (!request) return { status: 'invalid-form' };
      const current = readPending();
      if (current.status === 'storage-unavailable') return current;
      if (current.status === 'pending') return { status: 'unknown', requestId: current.request.requestId };
      try {
        ports.storage.save(request);
        const saved = readPending();
        if (saved.status !== 'pending' || JSON.stringify(saved.request) !== JSON.stringify(request)) {
          return { status: 'storage-unavailable' };
        }
      } catch {
        return { status: 'storage-unavailable' };
      }
      try {
        const result = resultFor(await send(request), request);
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

  async function getResult(): Promise<RepairCommandResult<V>> {
    if (busy) return { status: 'busy' };
    const pending = readPending();
    if (pending.status === 'storage-unavailable') return pending;
    if (pending.status === 'none') return { status: 'no-pending' };
    const { request } = pending;
    const unknown: CommandResult<V> = { status: 'unknown', requestId: request.requestId };
    busy = true;
    try {
      const requestId = await ports.createRequestId();
      if (!id(requestId) || requestId === request.requestId) return unknown;
      const reply = parseCommandResult(await ports.transport.getResult({
        protocolVersion: 1, requestId, objectId: request.objectId, operation: 'getResult',
        payload: { module: moduleFor(request), originalOperation: request.operation, originalOperationKey: request.operationKey },
      }));
      if (!reply.ok || reply.value.requestId !== requestId || reply.value.status !== 'succeeded'
        || !record(reply.value.value) || !Object.hasOwn(reply.value.value, 'original')) return unknown;
      const result = resultFor(reply.value.value.original, request);
      return result.status === 'succeeded' ? finish(request, result) : unknown;
    } catch {
      return unknown;
    } finally {
      busy = false;
    }
  }

  return { readPending, submit, getResult };
}
