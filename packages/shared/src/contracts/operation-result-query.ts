/** Public 01.08 query envelope. The original key is preserved exactly. */
export interface OperationResultQuery {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly objectId: string;
  readonly operation: 'getResult';
  readonly payload: { readonly module: string; readonly originalOperation: string; readonly originalOperationKey: string };
}

export function parseOperationResultQuery(input: unknown): OperationResultQuery | null {
  try {
    const fields = ['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'];
    if (!record(input) || Object.keys(input).some(k => !fields.includes(k)) || fields.some(k => !Object.hasOwn(input, k))) return null;
    const { protocolVersion, requestId, objectId, operation, payload } = input;
    if (protocolVersion !== 1 || !id(requestId) || !id(objectId) || operation !== 'getResult' || !record(payload)) return null;
    const keys = ['module', 'originalOperation', 'originalOperationKey'];
    if (Object.keys(payload).some(k => !keys.includes(k)) || keys.some(k => !Object.hasOwn(payload, k))) return null;
    const { module, originalOperation, originalOperationKey } = payload;
    if (!id(module) || !id(originalOperation) || typeof originalOperationKey !== 'string' || !originalOperationKey.trim()) return null;
    return { protocolVersion, requestId, objectId, operation, payload: { module, originalOperation, originalOperationKey } };
  } catch { return null; }
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
