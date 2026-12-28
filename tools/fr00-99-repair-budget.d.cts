export interface TrialRequest {
  readonly id: string;
  readonly tradeId: string;
  readonly phase: number;
  readonly kind: 'read' | 'mutation';
  readonly original?: { readonly id?: string; readonly subject: string; readonly operation: string; readonly key: string };
}

export type TrialSend = <T>(action: 'start' | 'commit' | 'rollback' | 'read' | 'write',
  transport: () => Promise<T>) => Promise<{ result: T; remaining: number }>;

export const singleTrade: {
  readLedger(directory: string): { hash: string; pending: readonly TrialRequest[]; tradeId: string };
  runSynthetic(directory: string, clock: () => number, requests: readonly TrialRequest[],
    work: (entry: TrialRequest, send: TrialSend) => Promise<'known' | 'unknown'>): Promise<PromiseSettledResult<'known' | 'unknown'>[]>;
};
