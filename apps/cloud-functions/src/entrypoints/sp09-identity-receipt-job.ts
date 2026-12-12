import { createCloudBaseIdentityReceiptSweep, sp09IdentityCollections,
  type CloudBaseIdentityDatabase, type CloudBaseIdentityTransaction,
} from '../adapters/identity-withdrawal-cloudbase';

export const sp09IdentityReceiptTrigger = {
  name: 'sp09IdentityReceiptExpiry', type: 'timer', config: '0 */5 * * * * *',
} as const;

export interface Sp09ReceiptSweepMetrics {
  readonly scanned: number;
  readonly deleted: number;
  readonly failed: number;
  readonly backlogMs: number;
  readonly alert: boolean;
}

/** Bind only to a server-side scheduled invocation. No caller-supplied cutoff or scope. */
export function createSp09IdentityReceiptJob<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>, report: (metrics: Sp09ReceiptSweepMetrics) => Promise<void>, clock = Date.now,
) {
  const sweep = createCloudBaseIdentityReceiptSweep(db, sp09IdentityCollections.receipts, clock);
  return async () => {
    const metrics = await sweep();
    await report(metrics);
    if (metrics.failed > 0) throw new Error('SP09_RECEIPT_SWEEP_PARTIAL_FAILURE');
    return metrics;
  };
}
