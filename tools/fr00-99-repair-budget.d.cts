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
  read(window: TrialBillingWindow): TrialAuthority;
  advance(previous: string | null, hash: string): boolean;
}

export interface TrialAuthority {
  readonly hash: string;
  readonly head: unknown;
  readonly evidence: unknown;
}

export interface TrialBillingWindow {
  readonly batchId: string;
  readonly environmentId: string;
  readonly instanceId: string;
  readonly buildDigest: string;
  readonly from: number;
  readonly through: number;
  readonly segmentOrigin: number;
}

export interface TrialSnapshot {
  readonly source: string;
  readonly version: number;
  readonly cutoff: number;
  readonly balance: number;
  readonly pending: number;
  readonly adjustment: number;
  readonly proof: string;
  readonly generation: number;
}

export const singleTrade: {
  runSynthetic(directory: string, clock: () => number, requests: readonly TrialRequest[],
    work: (entry: TrialRequest, send: TrialSend) => Promise<'known' | 'unknown'>,
    anchor?: TrialAnchor, rows?: RowGuard, requireCapacity?: (window: TrialBillingWindow, at: number,
      cutoff?: number, occupiedStarts?: readonly number[], previous?: TrialSnapshot, sending?: boolean,
      authority?: TrialAuthority) => {
        cutoff: number; checkedAt: number; snapshot: TrialSnapshot;
        occupiedStarts: readonly number[] }): Promise<PromiseSettledResult<'known' | 'unknown'>[]>;
  assertCleanup(directory: string, anchor: TrialAnchor, verify: (state: {
    hash: string; tradeId: string;
  }) => unknown, rows: RowGuard): string;
};
