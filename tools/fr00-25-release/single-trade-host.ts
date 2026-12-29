import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import { singleTrade, type TrialAnchor, type TrialAuthority, type TrialBillingWindow, type TrialRequest, type TrialSend,
  type TrialSnapshot } from '../fr00-99-repair-budget.cjs';
import type { SelectionTransaction } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-submit';
import type { CloudBaseF09TransactionDatabase } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import type { SingleRepairTradeTrial } from '../../packages/shared/src/application/repair-fee';
import { createIdempotencyDocumentId } from '../../packages/shared/src/contracts/idempotency';
import { sha256Utf8Hex } from '../../apps/cloud-functions/src/adapters/sha256-utf8';
import { rowGuard, type RowGuard, type TrialRows } from './single-trade-rows.cjs';
import { capacityGuard } from '../fr00-117-repair-capacity.cjs';
import { controlledCapacity, type TrialControl } from '../fr00-121-repair-control.cjs';

type Database = CloudBaseF09TransactionDatabase<SelectionTransaction>;
export type TrialLedger = {
  readonly directory: string; readonly clock: () => number; readonly rows: TrialRows;
  readonly anchor: TrialAnchor & { readonly entry?: TrialLedger['entry'] };
  readonly control: TrialControl;
  readonly entry?: {
    readonly allowance: number;
    acceptsTrade(tradeId: string, digest: string): boolean;
    accepts(directory: string, anchor: TrialAnchor, control: TrialControl): boolean;
    close(): void;
    run(work: () => ReturnType<typeof singleTrade.runSynthetic>): ReturnType<typeof singleTrade.runSynthetic>;
  };
};
type Permit = {
  directory: string; entry: TrialRequest; send: TrialSend; anchor: TrialAnchor;
  trial: SingleRepairTradeTrial;
  rows: RowGuard;
  claimed: boolean; known: boolean;
};
const permits = new AsyncLocalStorage<Permit>();
// A failed or unacknowledged stop must also block a fresh binding in this process.
const stoppedDirectories = new Set<string>();

function snapshot(data: object): object {
  const copy: unknown = JSON.parse(JSON.stringify(data));
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw new Error('REPAIR_TRIAL_SINGLE_ROW');
  return copy;
}

function transactionDatabase(database: Database, directory: string, anchor: TrialAnchor, digest: string): Database {
  return {
    async startTransaction() {
      const permit = permits.getStore();
      if (!permit?.claimed || permit.directory !== directory || permit.anchor !== anchor || permit.rows.digest !== digest) {
        throw new Error('REPAIR_TRIAL_UNRESERVED');
      }
      const send = async <T>(action: Parameters<TrialSend>[0], transport: () => Promise<T>) => {
        if (permits.getStore() !== permit) throw new Error('REPAIR_TRIAL_UNRESERVED');
        return (await permit.send(action, transport)).result;
      };
      const tx = await send('start', () => database.startTransaction());
      const deny = () => send('write', async () => { throw new Error('REPAIR_TRIAL_ACTION_DENIED'); });
      return {
        getTransactionId: () => tx.getTransactionId(),
        get commited() { return tx.commited; },
        get aborted() { return tx.aborted; },
        commit: () => send('commit', () => tx.commit()),
        rollback: () => send('rollback', () => tx.rollback()),
        collection: name => ({
          add: data => send('write', () => {
            const row = snapshot(data);
            permit.rows.insert(permit.entry, name, row);
            return tx.collection(name).add(row);
          }),
          doc: id => ({
            get: () => send('read', () => tx.collection(name).doc(id).get()),
            update: data => send('write', () => {
              const patch = snapshot(data);
              if (Object.hasOwn(patch, '_id') || Object.hasOwn(patch, 'upsert')) throw new Error('REPAIR_TRIAL_UPDATE_DENIED');
              permit.rows.update(permit.entry, name, id);
              return tx.collection(name).doc(id).update(patch);
            }),
            set: deny,
            remove: deny,
          }),
        }),
      };
    },
  };
}

/** Local launcher only. The SDK sender is never passed to the caller or supplied by an event. */
export function singleTradeHost(database: Database, trial: SingleRepairTradeTrial, environmentId: string, ledger?: TrialLedger,
  mapping?: { admissions: string; commissions: string; idempotency: string; outbox: string; controls: string }) {
  if (!ledger || typeof ledger.directory !== 'string' || !ledger.directory.trim() || typeof ledger.clock !== 'function' ||
    typeof ledger.anchor?.read !== 'function' || typeof ledger.anchor.advance !== 'function') {
    throw new Error('REPAIR_TRIAL_LEDGER_REQUIRED');
  }
  const directory = resolve(ledger.directory);
  const { clock, anchor, control, entry: gate } = ledger;
  if (anchor.entry !== gate || (gate && !gate.accepts(ledger.directory, anchor, control))) {
    throw new Error('REPAIR_TRIAL_ENTRY');
  }
  const { rows } = ledger;
  if (!rows?.names || !mapping || rows.names.idempotency !== mapping.idempotency ||
      rows.names.outbox !== mapping.outbox || rows.names.controls !== mapping.controls) {
    throw new Error('REPAIR_TRIAL_ROWS_REQUIRED');
  }
  const receipt = createIdempotencyDocumentId({ trustedScope: JSON.stringify([trial.applicantId, trial.feeId]),
    operation: 'public.fee.decide', operationKey: trial.operationKey }, sha256Utf8Hex);
  if (!receipt.ok || trial.applicantId === trial.publisherId) throw new Error('REPAIR_TRIAL_INVALID_CONFIGURATION');
  const config = { manifest: trial, fixtures: [...rows.fixtures], names: { ...rows.names },
    receiptId: receipt.documentId, mapping: { ...mapping }, sha256: sha256Utf8Hex };
  const { digest } = rowGuard(config);
  if (gate && !gate.acceptsTrade(trial.tradeId, digest)) throw new Error('REPAIR_TRIAL_ENTRY');
  const verifyCapacity = capacityGuard(trial.tradeId);
  const stopControl: TrialControl = {
    allowance: gate?.allowance,
    stop: (window, generation) => {
      gate?.close();
      stoppedDirectories.add(directory);
      return control.stop(window, generation);
    },
  };
  const requireCapacity = (window: TrialBillingWindow, now: number, cutoff?: number, occupiedStarts?: readonly number[],
    previous?: TrialSnapshot, sending?: boolean, authority?: TrialAuthority) => {
    if (window.environmentId !== environmentId) throw new Error('REPAIR_TRIAL_BILLING_WINDOW');
    if (stoppedDirectories.has(directory) || !authority || typeof control?.stop !== 'function') {
      throw new Error('REPAIR_TRIAL_CONTROL');
    }
    try {
      return controlledCapacity(stopControl, verifyCapacity, authority, now, window, clock, cutoff, occupiedStarts, previous, sending);
    } catch (error) {
      gate?.close();
      throw error;
    }
  };
  const runTrial = async (requests: readonly TrialRequest[], invoke: (entry: TrialRequest) => Promise<void>) => {
    if (stoppedDirectories.has(directory)) throw new Error('REPAIR_TRIAL_CONTROL');
    const guard = rowGuard(config);
    const work = () => singleTrade.runSynthetic(directory, clock, requests, async (entry, send) => {
      const permit = { directory, entry, send, anchor, trial, rows: guard, claimed: false, known: false };
      await permits.run(permit, () => invoke(entry));
      return permit.known ? 'known' : 'unknown';
    }, anchor, guard, requireCapacity);
    return gate ? gate.run(work) : work();
  };

  async function enter<T>(id: unknown, role: 'A' | 'B' | 'R', invoke: () => Promise<T>, denied: T): Promise<T> {
    const permit = permits.getStore();
    if (!permit || permit.claimed || permit.directory !== directory || permit.anchor !== anchor || permit.rows.digest !== digest) return denied;
    if (permit.trial.feeId !== trial.feeId || permit.trial.publisherId !== trial.publisherId ||
      permit.trial.applicantId !== trial.applicantId || permit.trial.requestId !== trial.requestId ||
      permit.trial.operationKey !== trial.operationKey || permit.trial.tradeId !== trial.tradeId) return denied;
    const { entry } = permit;
    const { original } = entry;
    if (entry.id !== id || entry.tradeId !== trial.tradeId || !original) return denied;
    if (role === 'B') {
      if (!['B1', 'B2', 'B3'].includes(entry.id) || entry.phase !== 1 || entry.kind !== 'mutation' || original.subject !== 'scheduler' ||
        original.operation !== 'job.formCommission' || original.key !== id) return denied;
    } else {
      if (original.subject !== trial.applicantId || original.operation !== 'fee.decide' || original.key !== trial.operationKey) return denied;
      if (role === 'A' && (entry.kind !== 'mutation' || entry.phase !== 1 || id !== trial.requestId)) return denied;
      if (role === 'R' && (entry.kind !== 'read' || entry.phase !== 2 || original.id !== trial.requestId)) return denied;
    }
    permit.claimed = true;
    const result = await invoke();
    permit.known = typeof result === 'object' && result !== null && 'status' in result &&
      ['succeeded', 'deferred', 'rejected'].some(status => status === result.status);
    return result;
  }
  const assertTrialCleanup = (verify: (state: { hash: string; tradeId: string }) => unknown) => {
    if (gate) throw new Error('cleanup blocked');
    return singleTrade.assertCleanup(directory, anchor, verify, rowGuard(config));
  };
  return { database: transactionDatabase(database, directory, anchor, digest), runTrial, enter, assertTrialCleanup };
}
