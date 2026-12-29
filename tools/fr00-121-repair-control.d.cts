import type { TrialBillingWindow, TrialSnapshot } from './fr00-99-repair-budget.cjs';
import type { capacityGuard } from './fr00-117-repair-capacity.cjs';

export interface TrialControl {
  read(window: TrialBillingWindow): unknown;
  stop(window: TrialBillingWindow, generation: number): boolean;
}

export function controlledCapacity(control: TrialControl, verify: ReturnType<typeof capacityGuard>,
  evidence: unknown, now: number, window: TrialBillingWindow, clock: () => number,
  cutoff?: number, occupied?: readonly number[], previous?: TrialSnapshot, sending?: boolean): {
    cutoff: number;
    occupiedStarts: readonly number[];
    snapshot: TrialSnapshot;
    checkedAt: number;
  };
