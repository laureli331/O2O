export interface TrialRequest {
  readonly id: string;
  readonly tradeId: string;
  readonly phase: number;
  readonly kind: 'read' | 'mutation';
  readonly original?: { readonly id?: string; readonly subject: string; readonly operation: string; readonly key: string };
}

export type TrialSend = <T>(action: 'start' | 'commit' | 'rollback' | 'read' | 'write',
  transport: () => Promise<T>) => Promise<{ result: T; remaining: number }>;

export interface TrialAnchor {
  read(): string;
  advance(previous: string | null, hash: string): boolean;
}

export const singleTrade: {
  readLedger(directory: string, anchor?: TrialAnchor): { hash: string; pending: readonly TrialRequest[]; tradeId: string };
  runSynthetic(directory: string, clock: () => number, requests: readonly TrialRequest[],
    work: (entry: TrialRequest, send: TrialSend) => Promise<'known' | 'unknown'>,
    anchor?: TrialAnchor): Promise<PromiseSettledResult<'known' | 'unknown'>[]>;
};
