import { executePrivateAddressBookWithPhysicalStore } from '../adapters/private-address-book-command-store';
import { createPrivateAddressBookOriginalCommandQueryPorts } from '../adapters/private-address-book-command-query-store';
import type { PrivateAddressBookIdempotencyDocumentReader } from '../adapters/private-address-book-command-query-store';
import { queryPrivateAddressBookOriginalCommand } from '../../../../packages/shared/src/application/private-address-book-command-query';
import type { PrivateAddressBookPhysicalAdapterDependencies } from '../../../../packages/shared/src/contracts/private-address-book-record-store';

const SYNTHETIC_OWNER_SCOPE = 'o2o:f09-test:synthetic-owner:v1';
const SYNTHETIC_ACCOUNT_ID = 'f09_test_owner_v1';
const ALLOWED_REQUEST_FIELDS = ['requestId', 'operationKey', 'command'] as const;
type F09TestFunctionUrlDependencies<TTransaction extends object> =
  Omit<PrivateAddressBookPhysicalAdapterDependencies<TTransaction>, 'resolveAccountId'> & {
    readonly readIdempotencyDocument: PrivateAddressBookIdempotencyDocumentReader;
  };

export interface ScfFunctionUrlResponse {
  readonly statusCode: number;
  readonly headers: { readonly 'Content-Type': 'application/json' };
  readonly body: string;
}

/**
 * Builds a local SCF event-function handler candidate for the isolated F09 test path.
 * The owner identity is fixed internally; event/body values are never treated as identity.
 * The handler has no authentication of its own and must not be exposed without a verified
 * platform-side CAM gate. It is not a production endpoint or proof of an SCF deployment.
 */
export function createF09TestFunctionUrlHandler<TTransaction extends object>(
  dependencies: F09TestFunctionUrlDependencies<TTransaction>,
): (event: unknown) => Promise<ScfFunctionUrlResponse> {
  const scopedDependencies: PrivateAddressBookPhysicalAdapterDependencies<TTransaction> = {
    ...dependencies,
    resolveAccountId: (trustedOwnerScope) => (
      trustedOwnerScope === SYNTHETIC_OWNER_SCOPE ? SYNTHETIC_ACCOUNT_ID : ''
    ),
  };

  return async (event: unknown): Promise<ScfFunctionUrlResponse> => {
    const parsed = parseFunctionUrlEvent(event);
    if (parsed.kind === 'method-not-allowed') {
      return jsonResponse(405, { error: { code: 'METHOD_NOT_ALLOWED' } });
    }
    if (parsed.kind === 'not-found') {
      return jsonResponse(404, { error: { code: 'NOT_FOUND' } });
    }
    if (parsed.kind === 'invalid-request') {
      return jsonResponse(400, { error: { code: 'INVALID_REQUEST_ENVELOPE' } });
    }

    try {
      if (parsed.route === 'query') {
        const queryPorts = createPrivateAddressBookOriginalCommandQueryPorts(
          dependencies.readIdempotencyDocument,
        );
        const outcome = await queryPrivateAddressBookOriginalCommand({
          trustedOwnerScope: SYNTHETIC_OWNER_SCOPE,
          requestId: parsed.request.requestId,
          operationKey: parsed.request.operationKey,
          command: parsed.request.command,
        }, {
          sha256Utf8Hex: dependencies.sha256Utf8Hex,
          ...queryPorts,
        });
        return jsonResponse(200, outcome);
      }

      const outcome = await executePrivateAddressBookWithPhysicalStore({
        trustedOwnerScope: SYNTHETIC_OWNER_SCOPE,
        requestId: parsed.request.requestId,
        operationKey: parsed.request.operationKey,
        command: parsed.request.command,
      }, scopedDependencies);
      return jsonResponse(200, outcome);
    } catch {
      return jsonResponse(500, {
        error: {
          code: 'F09_TEST_HANDLER_FAILED',
          requestId: parsed.request.requestId,
        },
      });
    }
  };
}

type ParsedFunctionUrlEvent =
  | { readonly kind: 'method-not-allowed' }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'invalid-request' }
  | {
    readonly kind: 'request';
    readonly route: 'command' | 'query';
    readonly request: {
      readonly requestId: string;
      readonly operationKey: string;
      readonly command: unknown;
    };
  };

function parseFunctionUrlEvent(input: unknown): ParsedFunctionUrlEvent {
  if (!isRecord(input)) return { kind: 'invalid-request' };
  if (input.httpMethod !== 'POST') return { kind: 'method-not-allowed' };
  if (input.path !== '/' && input.path !== '/query') return { kind: 'not-found' };
  if (typeof input.body !== 'string') return { kind: 'invalid-request' };

  let body: unknown;
  try {
    body = JSON.parse(input.body) as unknown;
  } catch {
    return { kind: 'invalid-request' };
  }
  if (!isRecord(body) || !hasExactFields(body, ALLOWED_REQUEST_FIELDS)) {
    return { kind: 'invalid-request' };
  }
  if (!isNonblankString(body.requestId) || !isNonblankString(body.operationKey)) {
    return { kind: 'invalid-request' };
  }
  if (!Object.prototype.hasOwnProperty.call(body, 'command')) {
    return { kind: 'invalid-request' };
  }

  return {
    kind: 'request',
    route: input.path === '/query' ? 'query' : 'command',
    request: {
      requestId: body.requestId,
      operationKey: body.operationKey,
      command: body.command,
    },
  };
}

function jsonResponse(statusCode: number, body: unknown): ScfFunctionUrlResponse {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function hasExactFields(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(record);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function isNonblankString(input: unknown): input is string {
  return typeof input === 'string' && input.trim().length > 0;
}
