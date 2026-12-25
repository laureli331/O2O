import { parseCommandEnvelope } from '../../../../packages/shared/src/contracts/command';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';
import { parseRepairWithdrawalCommand } from '../../../../packages/shared/src/application/repair-application-withdrawal';
import type { CommandResult, CommandErrorCategory } from '../../../../packages/shared/src/contracts/result';
import { formatRepairWithdrawalOutcome, formatRepairWithdrawalLookup, formatRepairCandidateOutcome } from '../../../../packages/shared/src/contracts/repair-gateway-result';

type Handler = (input: unknown, context: unknown) => Promise<unknown>;
interface RepairHandlers {
  readonly write: Handler; readonly writeQuery: Handler; readonly select: Handler; readonly selectionQuery: Handler;
  readonly withdrawalResult: Handler;
}
const localRoutes: Readonly<Record<string, string>> = Object.freeze({
  '/__local/fr00-71/repair/publish': 'repair.publish', '/__local/fr00-71/repair/apply': 'repair.apply',
  '/__local/fr00-71/repair/withdraw': 'application.withdraw', '/__local/fr00-71/repair/select': 'request.select',
  '/__local/fr00-71/repair/result': 'result',
});

/** Local candidate routes expose the existing internal commands, never the internal notification consumer. */
export function createLocalRepairRouter(handlers: RepairHandlers) {
  function ownsHttp(path: string, body: string) {
    if (path === '/api/v1/application/withdraw' || Object.hasOwn(localRoutes, path)) return true;
    if (path !== '/api/v1/operation/getResult') return false;
    try { return withdrawalQuery(JSON.parse(body)); } catch { return false; }
  }
  function ownsCloud(event: unknown) {
    try {
      if (!record(event)) return false;
      const module = own(event, 'module');
      if (module === 'repairCandidate' || module === 'repairCandidateQuery') return true;
      const request = own(event, 'request');
      return (module === 'application' && record(request) && own(request, 'operation') === 'withdraw')
        || (module === 'operation' && withdrawalQuery(request));
    } catch { return false; }
  }
  async function dispatch(mode: string, input: unknown, context: unknown): Promise<CommandResult<unknown> | null> {
    if (!record(input)) return null;
    const requestId = own(input, 'requestId');
    if (typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) return null;
    const reject = (category: CommandErrorCategory, code: string): CommandResult<unknown> => ({ status: 'rejected', requestId,
      error: { category, code, requestId } });
    try {
      if (mode === 'withdraw') {
        const envelope = parseCommandEnvelope(input);
        if (!envelope.ok || envelope.value.operation !== 'withdraw') return reject('invalid-input', 'INVALID_OBJECT');
        const command = { ...envelope.value, operation: 'application.withdraw' };
        if (!parseRepairWithdrawalCommand(command)) return reject('invalid-input', 'INVALID_FIELD');
        return formatRepairWithdrawalOutcome(await handlers.write(command, context), requestId);
      }
      if (mode === 'withdrawResult') {
        if (!withdrawalQuery(input)) return reject('invalid-input', 'INVALID_FIELD');
        return formatRepairWithdrawalLookup(await handlers.withdrawalResult(input, context), requestId);
      }
      const parsed = parseCommandEnvelope(input);
      if (!parsed.ok || !['repair.publish', 'repair.apply', 'application.withdraw', 'request.select'].includes(parsed.value.operation)
        || (mode !== 'result' && parsed.value.operation !== mode)) return reject('invalid-input', 'INVALID_OBJECT');
      const select = parsed.value.operation === 'request.select';
      const handler = mode === 'result' ? (select ? handlers.selectionQuery : handlers.writeQuery) : (select ? handlers.select : handlers.write);
      return formatRepairCandidateOutcome(await handler(input, context), requestId);
    } catch { return { status: 'unknown', requestId }; }
  }
  return { ownsHttp, ownsCloud,
    async http(method: string, path: string, body: string, context: unknown) {
      if (method !== 'POST') return transport(405, 'METHOD_NOT_ALLOWED');
      let input: unknown;
      try { input = JSON.parse(body); } catch { return transport(400, 'INVALID_REQUEST_ENVELOPE'); }
      const mode = path === '/api/v1/application/withdraw' ? 'withdraw' : path === '/api/v1/operation/getResult' ? 'withdrawResult' : localRoutes[path];
      const result = mode ? await dispatch(mode, input, context) : null;
      if (!result) return transport(400, 'INVALID_REQUEST_ENVELOPE');
      const statusCode = result.status === 'rejected' ? result.error.category === 'invalid-input' ? 400
        : result.error.category === 'unauthenticated' ? 401 : result.error.category === 'forbidden' ? 403 : 409 : 200;
      return { statusCode, headers: { 'Content-Type': 'application/json' as const }, body: JSON.stringify(result) };
    },
    async cloud(event: unknown, context: unknown) {
      try {
        if (!record(event) || Object.keys(event).some(k => k !== 'module' && k !== 'request')) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        const module = own(event, 'module'); const request = own(event, 'request');
        const mode = module === 'application' ? 'withdraw' : module === 'operation' ? 'withdrawResult'
          : module === 'repairCandidateQuery' ? 'result' : module === 'repairCandidate' && record(request) ? own(request, 'operation') : null;
        if (typeof mode !== 'string' || !['withdraw', 'withdrawResult', 'result', 'repair.publish', 'repair.apply', 'application.withdraw', 'request.select'].includes(mode)) {
          return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        }
        return await dispatch(mode, request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
      } catch { return { transportError: 'INVALID_REQUEST_ENVELOPE' }; }
    },
  };
}
function withdrawalQuery(input: unknown) {
  const query = parseOperationResultQuery(input);
  return !!query && query.payload.module === 'application' && query.payload.originalOperation === 'withdraw';
}
function own(value: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function transport(statusCode: number, code: string) {
  return { statusCode, headers: { 'Content-Type': 'application/json' as const }, body: JSON.stringify({ error: { code } }) };
}
