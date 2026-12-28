import type { RowGuard } from './fr00-25-release/single-trade-rows.cjs';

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
  runSynthetic(directory: string, clock: () => number, requests: readonly TrialRequest[],
    work: (entry: TrialRequest, send: TrialSend) => Promise<'known' | 'unknown'>,
    anchor?: TrialAnchor, rows?: RowGuard, requireCapacity?: () => void): Promise<PromiseSettledResult<'known' | 'unknown'>[]>;
  assertCleanup(directory: string, anchor: TrialAnchor, verify: (state: {
    hash: string; tradeId: string;
  }) => unknown, rows: RowGuard): string;
};
