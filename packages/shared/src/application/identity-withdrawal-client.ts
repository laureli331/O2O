export type IdentityWithdrawalEvent = { readonly mode: 'prepare' }
  | { readonly mode: 'submit'; readonly operationId: string; readonly ticket: string }
  | { readonly mode: 'query'; readonly operationId: string; readonly credential: string };

export interface IdentityWithdrawalTransport {
  readonly invoke: (event: IdentityWithdrawalEvent) => Promise<unknown>;
}

export interface IdentityReceiptQuery {
  readonly operationId: string;
  readonly credential: string;
}

const operation = /^[a-f0-9]{32}$/;
const credential = /^[a-f0-9]{64}$/;

export function parseIdentityReceiptQuery(text: string): IdentityReceiptQuery | undefined {
  const [operationId, proof, extra] = text.trim().split(/\s+/);
  if (extra !== undefined || !operationId || !proof || !operation.test(operationId) || !credential.test(proof)) return;
  return { operationId, credential: proof };
}

export function createIdentityWithdrawalClient(transport: IdentityWithdrawalTransport) {
  async function locate(query: IdentityReceiptQuery) {
    try {
      return object(await transport.invoke({ mode: 'query', ...query }))?.status === 'completed' ? 'completed' : 'unavailable';
    } catch { return 'unavailable'; }
  }

  return {
    async prepare() {
      try {
        const reply = object(await transport.invoke({ mode: 'prepare' }));
        if (reply?.status !== 'prepared' || typeof reply.operationId !== 'string' || !operation.test(reply.operationId)
          || typeof reply.credential !== 'string' || !credential.test(reply.credential)
          || typeof reply.ticket !== 'string' || !/^[0-9]{1,16}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(reply.ticket)) return;
        const { operationId, ticket } = reply;
        const query = { operationId, credential: reply.credential };
        let submission: Promise<'completed' | 'rejected' | 'unknown'> | undefined;
        return {
          copyText: `${query.operationId} ${query.credential}`,
          async query() { return locate(query); },
          submit() {
            submission ??= submit();
            return submission;
          },
        };

        async function submit() {
          try {
            const result = object(await transport.invoke({ mode: 'submit', operationId, ticket }));
            if (result?.status === 'completed' || result?.status === 'rejected') return result.status;
          } catch { /* A lost response may have committed. Check the original operation below. */ }
          return await locate(query) === 'completed' ? 'completed' as const : 'unknown' as const;
        }
      } catch { return; }
    },
    async query(text: string) {
      const parsed = parseIdentityReceiptQuery(text);
      return parsed ? locate(parsed) : 'invalid';
    },
  };
}

function object(input: unknown): Record<string, unknown> | undefined {
  return typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : undefined;
}
