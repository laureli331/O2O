import type { SingleRepairTradeTrial } from '../../packages/shared/src/application/repair-fee';
import type { TrialRequest } from '../fr00-99-repair-budget.cjs';

export interface TrialRows {
  readonly fixtures: readonly string[];
  readonly names: Readonly<Record<'outbox' | 'idempotency' | 'controls' | 'trades' | 'settlements' | 'fees' |
    'decisionFacts' | 'stages' | 'proposalFacts' | 'order' | 'stageId' | 'baseFeeId', string>>;
}
export interface RowGuard {
  readonly digest: string;
  readonly requestId: string;
  insert(entry: TrialRequest, name: string, data: object): void;
  update(entry: TrialRequest, name: string, id: string): void;
  attempted(): Set<string>;
  assertCleanupKeys(keys: readonly string[], attempts: readonly string[]): void;
}
export function rowGuard(config: TrialRows & {
  manifest: SingleRepairTradeTrial;
  receiptId: string;
  mapping: { admissions: string; commissions: string };
  sha256: (input: string) => string;
}): RowGuard;
