import type { TrialBillingWindow } from './fr00-99-repair-budget.cjs';

export function capacityGuard(tradeId: string): (evidence: unknown, now: number, bound: TrialBillingWindow,
  checkedAt: number, minimumCutoff?: number, priorOccupied?: readonly number[], reservedRequests?: number) => {
    cutoff: number;
    occupiedStarts: readonly number[];
  };
