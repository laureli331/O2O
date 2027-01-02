import { parseErrandRatingLookup } from '../../../../packages/shared/src/contracts/errand-rating-command';
import { parseCommandEnvelope } from '../../../../packages/shared/src/contracts/command';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';
import { parseRepairWithdrawalCommand } from '../../../../packages/shared/src/application/repair-application-withdrawal';
import type { CommandResult, CommandErrorCategory } from '../../../../packages/shared/src/contracts/result';
import { formatRepairWithdrawalOutcome, formatRepairWithdrawalLookup, formatRepairCandidateOutcome } from '../../../../packages/shared/src/contracts/repair-gateway-result';

type Handler = (input: unknown, context: unknown) => Promise<unknown>;
interface RepairHandlers {
  readonly write: Handler; readonly writeQuery: Handler; readonly select: Handler; readonly selectionQuery: Handler;
  readonly withdrawalResult: Handler;
  readonly publicRepair?: { readonly submit: Handler; readonly query: Handler; readonly contact: Handler;
    readonly tradeDetail: Handler;
    readonly orders: Handler;
    readonly roster?: Handler;
    readonly legacySelectionAllowed?: (input: unknown, context: unknown) => Promise<boolean>;
    readonly lifecycle: Handler; readonly lifecycleQuery: Handler; readonly fee?: Handler; readonly feeQuery?: Handler;
    readonly objection?: Handler; readonly objectionQuery?: Handler;
    readonly rating?: (input: unknown, context: unknown, mode: 'eligibility' | 'submit' | 'edit' | 'lookup' | 'reply' | 'mine') => Promise<unknown>;
    readonly publicErrandRatings?: Handler;
    readonly readErrandBills?: Handler;
    readonly file: Handler };
}
const publicRoutes: Readonly<Record<string, { readonly module: string; readonly operation: string }>> = Object.freeze({
  '/api/v1/file/getAccess': { module: 'file', operation: 'getAccess' },
  '/api/v1/file/prepare': { module: 'file', operation: 'prepare' },
  '/api/v1/file/complete': { module: 'file', operation: 'complete' },
  '/api/v1/demand/publish': { module: 'demand', operation: 'publish' },
  '/api/v1/demand/reopen': { module: 'demand', operation: 'reopen' },
  '/api/v1/application/submit': { module: 'application', operation: 'submit' },
  '/api/v1/application/mine': { module: 'application', operation: 'mine' },
  '/api/v1/application/list': { module: 'application', operation: 'list' },
  '/api/v1/trade/list': { module: 'trade', operation: 'list' },
  '/api/v1/application/update': { module: 'application', operation: 'update' },
  '/api/v1/application/ackPolicy': { module: 'application', operation: 'ackPolicy' },
  '/api/v1/trade/selectApplicant': { module: 'trade', operation: 'selectApplicant' },
  '/api/v1/trade/get': { module: 'trade', operation: 'get' },
  '/api/v1/trade/getContact': { module: 'trade', operation: 'getContact' },
  '/api/v1/trade/decideChange': { module: 'trade', operation: 'decideChange' },
  '/api/v1/trade/requestCancel': { module: 'trade', operation: 'requestCancel' },
  '/api/v1/trade/requestRelease': { module: 'trade', operation: 'requestRelease' },
  '/api/v1/account/bindPhone': { module: 'account', operation: 'bindPhone' },
});
const localRoutes: Readonly<Record<string, string>> = Object.freeze({
  '/__local/fr00-71/repair/publish': 'repair.publish', '/__local/fr00-71/repair/apply': 'repair.apply',
  '/__local/fr00-71/repair/withdraw': 'application.withdraw', '/__local/fr00-71/repair/select': 'request.select',
  '/__local/fr00-71/repair/result': 'result',
});

/** Local candidate routes expose the existing internal commands, never the internal notification consumer. */
export function createLocalRepairRouter(handlers: RepairHandlers) {
  function ownsHttp(path: string, body: string) {
    if (handlers.publicRepair?.readErrandBills && ['/api/v1/bill/list','/api/v1/bill/get'].includes(path)) return true;
    if (path === '/api/v1/application/mine' || path === '/api/v1/trade/list') return true;
    if (publicRoutes[path]?.module === 'file') return true;
    if (path === '/api/v1/trade/get' || path === '/api/v1/trade/getContact' || path === '/api/v1/trade/decideChange' || path === '/api/v1/trade/requestCancel' || path === '/api/v1/account/bindPhone'
      || (path.startsWith('/api/v1/job/') && internalRepairJob(path.slice('/api/v1/job/'.length)))) return true;
    if (handlers.publicRepair?.publicErrandRatings && path === '/api/v1/rating/publicList') return true;
    if (handlers.publicRepair?.rating && ['/api/v1/rating/eligibility','/api/v1/rating/submit','/api/v1/rating/edit','/api/v1/rating/reply','/api/v1/rating/mine'].includes(path)) return true;
    if (handlers.publicRepair?.objection && path === '/api/v1/trade/raiseObjection') return true;
    if (handlers.publicRepair?.fee && feeOperation(path)) return true;
    if (handlers.publicRepair && Object.hasOwn(publicRoutes, path)) return true;
    if (path === '/api/v1/application/withdraw' || Object.hasOwn(localRoutes, path)) return true;
    if (path !== '/api/v1/operation/getResult') return false;
    try { const input: unknown = JSON.parse(body); return (!!handlers.publicRepair?.rating && !!parseErrandRatingLookup(input)) || withdrawalQuery(input) || lifecycleQuery(input) || fileQuery(input)
      || (!!handlers.publicRepair?.objectionQuery && objectionQuery(input))
      || (!!handlers.publicRepair?.feeQuery && feeQuery(input)) || (!!handlers.publicRepair && publicQuery(input)); } catch { return false; }
  }
  function ownsCloud(event: unknown) {
    try {
      if (!record(event)) return false;
      const module = own(event, 'module');
      if (module === 'repairCandidate' || module === 'repairCandidateQuery') return true;
      const request = own(event, 'request');
      if (handlers.publicRepair?.readErrandBills && module === 'bill' && record(request)
        && ['list','get'].some(op => own(request, 'operation') === op)) return true;
      if (fileRoute(module, request)) return true;
      if (handlers.publicRepair?.publicErrandRatings && module === 'rating' && record(request) && own(request, 'operation') === 'publicList') return true;
      if (handlers.publicRepair?.rating && ((module === 'rating' && record(request) && ['eligibility','submit','edit','reply','mine'].some(op => own(request, 'operation') === op))
        || (module === 'operation' && !!parseErrandRatingLookup(request)))) return true;
      return (module === 'application' && record(request) && own(request, 'operation') === 'withdraw')
        || lifecycleRoute(module, request) || (module === 'operation' && lifecycleQuery(request))
        || (!!handlers.publicRepair?.objection && objectionRoute(module, request))
        || (!!handlers.publicRepair?.objectionQuery && module === 'operation' && objectionQuery(request))
        || (!!handlers.publicRepair?.fee && feeRoute(module, request)) || (!!handlers.publicRepair?.feeQuery && module === 'operation' && feeQuery(request))
        || (module === 'job' && record(request) && internalRepairJob(own(request, 'operation')))
        || ordersRoute(module, request)
        || (module === 'trade' && record(request) && ['get', 'getContact'].some(op => own(request, 'operation') === op))
        || (module === 'operation' && withdrawalQuery(request))
        || (!!handlers.publicRepair && (publicCloud(module, request) || (module === 'operation' && publicQuery(request))));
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
      if (select && handlers.publicRepair?.legacySelectionAllowed
        && !await handlers.publicRepair.legacySelectionAllowed(input, context)) return reject('forbidden', 'ACCESS_DENIED');
      const handler = mode === 'result' ? (select ? handlers.selectionQuery : handlers.writeQuery) : (select ? handlers.select : handlers.write);
      return formatRepairCandidateOutcome(await handler(input, context), requestId);
    } catch { return { status: 'unknown', requestId }; }
  }
  return { ownsHttp, ownsCloud,
    async http(method: string, path: string, body: string, context: unknown) {
      if (method !== 'POST') return transport(405, 'METHOD_NOT_ALLOWED');
      let input: unknown;
      try { input = JSON.parse(body); } catch { return transport(400, 'INVALID_REQUEST_ENVELOPE'); }
      if (handlers.publicRepair?.readErrandBills && ['/api/v1/bill/list','/api/v1/bill/get'].includes(path)) {
        if (!record(input) || own(input, 'operation') !== path.split('/').at(-1)) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        const result = await handlers.publicRepair.readErrandBills(input, context);
        const response = result ? httpResult(result as CommandResult<unknown>) : transport(400, 'INVALID_REQUEST_ENVELOPE');
        return { ...response, headers: { ...response.headers, 'Cache-Control': 'no-store' } };
      }
      if (path === '/api/v1/rating/publicList' && handlers.publicRepair?.publicErrandRatings) {
        const result = await handlers.publicRepair.publicErrandRatings(input, context);
        if (!result) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        const response = httpResult(result as CommandResult<unknown>);
        return { ...response, headers: { ...response.headers, 'Cache-Control': 'no-store' } };
      }
      const ratingMode = path === '/api/v1/rating/eligibility' ? 'eligibility' : path === '/api/v1/rating/submit' ? 'submit' : path === '/api/v1/rating/edit' ? 'edit'
        : path === '/api/v1/rating/reply' ? 'reply' : path === '/api/v1/rating/mine' ? 'mine'
        : path === '/api/v1/operation/getResult' && parseErrandRatingLookup(input) ? 'lookup' : null;
      if (ratingMode && handlers.publicRepair?.rating) {
        if (!record(input) || (ratingMode !== 'lookup' && own(input, 'operation') !== ratingMode)) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        const result = await handlers.publicRepair.rating(input, context, ratingMode);
        if (!result) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        const response = httpResult(result as CommandResult<unknown>);
        return { ...response, headers: { ...response.headers, 'Cache-Control': 'no-store' } };
      }
      const feeAction = path === '/api/v1/trade/raiseObjection' ? 'raiseObjection' : feeOperation(path);
      const feeHandler = feeAction === 'raiseObjection' ? handlers.publicRepair?.objection
        : path === '/api/v1/operation/getResult' && objectionQuery(input) ? handlers.publicRepair?.objectionQuery
        : feeAction ? handlers.publicRepair?.fee
        : path === '/api/v1/operation/getResult' && feeQuery(input) ? handlers.publicRepair?.feeQuery : undefined;
      if (feeHandler) {
        if (!record(input) || (feeAction && own(input, 'operation') !== feeAction)) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        const result = await feeHandler(input, context);
        return result ? httpResult(result as CommandResult<unknown>) : transport(400, 'INVALID_REQUEST_ENVELOPE');
      }
      const publicRoute = publicRoutes[path];
      const fileResult = path === '/api/v1/operation/getResult' && fileQuery(input);
      if ((path.startsWith('/api/v1/job/') && internalRepairJob(path.slice('/api/v1/job/'.length)))
        || (!handlers.publicRepair && (publicRoute || lifecycleQuery(input) || fileResult))) return transport(403, 'ACCESS_DENIED');
      if (handlers.publicRepair && (publicRoute || fileResult || (path === '/api/v1/operation/getResult' && (publicQuery(input) || lifecycleQuery(input))))) {
        if (!record(input) || typeof own(input, 'requestId') !== 'string' || !id(own(input, 'requestId'))) return transport(400, 'INVALID_REQUEST_ENVELOPE');
        if (publicRoute && own(input, 'operation') !== publicRoute.operation) {
          const requestId = own(input, 'requestId') as string;
          return httpResult({ status: 'rejected', requestId, error: { category: 'invalid-input', code: 'INVALID_OBJECT', requestId } });
        }
        if (publicRoute?.module === 'demand' && otherForm(input)) return undefined;
        const handler = publicRoute?.module === 'application' && publicRoute.operation === 'list' ? handlers.publicRepair.roster
          : publicRoute?.module === 'file' || fileResult ? handlers.publicRepair.file
          : publicRoute && ordersRoute(publicRoute.module, input) ? handlers.publicRepair.orders
          : publicRoute?.operation === 'get' ? handlers.publicRepair.tradeDetail
          : publicRoute?.operation === 'getContact' ? handlers.publicRepair.contact
          : publicRoute && lifecycleRoute(publicRoute.module, input) ? handlers.publicRepair.lifecycle
          : !publicRoute && lifecycleQuery(input) ? handlers.publicRepair.lifecycleQuery
          : publicRoute ? handlers.publicRepair.submit : handlers.publicRepair.query;
        if (!handler) return transport(403, 'ACCESS_DENIED');
        const result = await handler(input, context);
        if (result === undefined) return undefined;
        const response = result ? httpResult(result as CommandResult<unknown>) : transport(400, 'INVALID_REQUEST_ENVELOPE');
        return publicRoute?.module === 'file' || fileResult || publicRoute?.operation === 'get' || publicRoute?.operation === 'getContact' || ordersRoute(publicRoute?.module, input)
          ? { ...response, headers: { ...response.headers, 'Cache-Control': 'no-store' } } : response;
      }
      const mode = path === '/api/v1/application/withdraw' ? 'withdraw' : path === '/api/v1/operation/getResult' ? 'withdrawResult' : localRoutes[path];
      const result = mode ? await dispatch(mode, input, context) : null;
      if (!result) return transport(400, 'INVALID_REQUEST_ENVELOPE');
      return httpResult(result);
    },
    async cloud(event: unknown, context: unknown) {
      try {
        if (!record(event) || Object.keys(event).some(k => k !== 'module' && k !== 'request')) return { transportError: 'INVALID_REQUEST_ENVELOPE' };
        const module = own(event, 'module'); const request = own(event, 'request');
        if (handlers.publicRepair?.readErrandBills && module === 'bill' && record(request)
          && ['list','get'].some(op => own(request, 'operation') === op))
          return await handlers.publicRepair.readErrandBills(request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        if (handlers.publicRepair?.publicErrandRatings && module === 'rating' && record(request) && own(request, 'operation') === 'publicList')
          return await handlers.publicRepair.publicErrandRatings(request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        if (handlers.publicRepair?.rating && module === 'rating' && record(request)) {
          const op = own(request, 'operation');
          if (op === 'eligibility' || op === 'submit' || op === 'edit' || op === 'reply' || op === 'mine') return await handlers.publicRepair.rating(request, context, op) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        }
        if (handlers.publicRepair?.rating && module === 'operation' && parseErrandRatingLookup(request))
          return await handlers.publicRepair.rating(request, context, 'lookup') ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        if (fileRoute(module, request)) {
          if (!handlers.publicRepair) return { transportError: 'ACCESS_DENIED' };
          return await handlers.publicRepair.file(request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        }
        if (module === 'job' && record(request) && internalRepairJob(own(request, 'operation'))) return { transportError: 'ACCESS_DENIED' };
        if (module === 'application' && record(request) && own(request, 'operation') === 'list' && handlers.publicRepair?.roster) {
          const result = await handlers.publicRepair.roster(request, context);
          return result ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        }
        const feeHandler = objectionRoute(module, request) ? handlers.publicRepair?.objection
          : module === 'operation' && objectionQuery(request) ? handlers.publicRepair?.objectionQuery
          : feeRoute(module, request) ? handlers.publicRepair?.fee
          : module === 'operation' && feeQuery(request) ? handlers.publicRepair?.feeQuery : undefined;
        if (feeHandler) return await feeHandler(request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        if (lifecycleRoute(module, request) || (module === 'operation' && lifecycleQuery(request))) {
          if (!handlers.publicRepair) return { transportError: 'ACCESS_DENIED' };
          const handler = module === 'operation' ? handlers.publicRepair.lifecycleQuery : handlers.publicRepair.lifecycle;
          return await handler(request, context) ?? { transportError: 'INVALID_REQUEST_ENVELOPE' };
        }
        if (ordersRoute(module, request)) {
          if (!handlers.publicRepair) return { transportError: 'ACCESS_DENIED' };
          return await handlers.publicRepair.orders(request, context);
        }
        if (module === 'trade' && record(request) && ['get', 'getContact'].some(op => own(request, 'operation') === op) && !handlers.publicRepair) {
          return { transportError: 'ACCESS_DENIED' };
        }
        if (handlers.publicRepair && (publicCloud(module, request) || (module === 'operation' && publicQuery(request)))) {
          if (module === 'demand' && record(request) && otherForm(request)) return undefined;
          const handler = module === 'operation' ? handlers.publicRepair.query
            : module === 'trade' && record(request) && own(request, 'operation') === 'get' ? handlers.publicRepair.tradeDetail
            : module === 'trade' && record(request) && own(request, 'operation') === 'getContact' ? handlers.publicRepair.contact : handlers.publicRepair.submit;
          const result = await handler(request, context);
          return result === null ? { transportError: 'INVALID_REQUEST_ENVELOPE' } : result;
        }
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
function ordersRoute(module: unknown, request: unknown) {
  return record(request) && ((module === 'application' && own(request, 'operation') === 'mine')
    || (module === 'trade' && own(request, 'operation') === 'list'));
}
function fileQuery(input: unknown) {
  const query = parseOperationResultQuery(input);
  return query?.payload.module === 'file' && ['prepare', 'complete'].includes(query.payload.originalOperation);
}
function fileRoute(module: unknown, request: unknown) {
  return (module === 'operation' && fileQuery(request))
    || (module === 'file' && record(request) && ['getAccess', 'prepare', 'complete'].some(operation => own(request, 'operation') === operation));
}
function publicCloud(module: unknown, request: unknown) {
  if (!record(request)) return false;
  const operation = own(request, 'operation');
  return (module === 'demand' && (operation === 'publish' || operation === 'reopen'))
    || (module === 'application' && (operation === 'submit' || operation === 'update' || operation === 'ackPolicy' || operation === 'list'))
    || (module === 'trade' && (operation === 'selectApplicant' || operation === 'getContact' || operation === 'get'));
}
function lifecycleRoute(module: unknown, request: unknown) {
  return record(request) && ((module === 'trade' && ['decideChange', 'requestCancel', 'requestRelease'].some(op => own(request, 'operation') === op))
    || (module === 'account' && own(request, 'operation') === 'bindPhone'));
}
function feeOperation(path: string) {
  if (path === '/api/v1/fee/decide') return 'decide';
  if (path === '/api/v1/fee/history') return 'history';
  if (path === '/api/v1/fee/propose') return 'propose';
  if (path === '/api/v1/fee/withdraw') return 'withdraw';
  if (path === '/api/v1/trade/proposeChange') return 'proposeChange';
  if (path === '/api/v1/trade/withdrawChange') return 'withdrawChange';
  return null;
}
function feeRoute(module: unknown, request: unknown) {
  return record(request) && ((module === 'fee' && ['decide', 'history', 'propose', 'withdraw'].some(operation => own(request, 'operation') === operation))
    || (module === 'trade' && ['proposeChange', 'withdrawChange'].some(operation => own(request, 'operation') === operation)));
}
function feeQuery(input: unknown) {
  const q = parseOperationResultQuery(input);
  return (q?.payload.module === 'fee' && ['decide', 'propose', 'withdraw'].includes(q.payload.originalOperation))
    || (q?.payload.module === 'trade' && ['proposeChange', 'withdrawChange'].includes(q.payload.originalOperation));
}
function objectionRoute(module: unknown, request: unknown) {
  return module === 'trade' && record(request) && own(request, 'operation') === 'raiseObjection';
}
function objectionQuery(input: unknown) {
  const query = parseOperationResultQuery(input);
  return query?.payload.module === 'trade' && query.payload.originalOperation === 'raiseObjection';
}
function internalRepairJob(operation: unknown) {
  return operation === 'expireTrade' || operation === 'scanDue' || operation === 'formCommission';
}
function lifecycleQuery(input: unknown) {
  const q = parseOperationResultQuery(input);
  return !!q && ((q.payload.module === 'trade' && ['decideChange', 'requestCancel', 'requestRelease'].includes(q.payload.originalOperation))
    || (q.payload.module === 'account' && q.payload.originalOperation === 'bindPhone'));
}
function otherForm(request: Record<string, unknown>) {
  const payload = own(request, 'payload'); const form = record(payload) ? own(payload, 'form') : null;
  const kind = record(form) ? own(form, 'kind') : null;
  return typeof kind === 'string' && ['闲置', '其它'].includes(kind);
}
function publicQuery(input: unknown) {
  const q = parseOperationResultQuery(input);
  return !!q && ((q.payload.module === 'demand' && ['publish', 'reopen'].includes(q.payload.originalOperation))
    || (q.payload.module === 'application' && ['submit', 'update', 'ackPolicy'].includes(q.payload.originalOperation))
    || (q.payload.module === 'trade' && q.payload.originalOperation === 'selectApplicant'));
}
function id(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function httpResult(result: CommandResult<unknown>) {
  const statusCode = result.status === 'rejected' ? result.error.category === 'invalid-input' ? 400
    : result.error.category === 'unauthenticated' ? 401 : result.error.category === 'forbidden' ? 403 : 409 : 200;
  return { statusCode, headers: { 'Content-Type': 'application/json' as const }, body: JSON.stringify(result) };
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
