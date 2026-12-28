import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import { singleTrade, type TrialRequest, type TrialSend } from '../fr00-99-repair-budget.cjs';
import type { SelectionTransaction } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-submit';
import type { CloudBaseF09TransactionDatabase } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import type { SingleRepairTradeTrial } from '../../packages/shared/src/application/repair-fee';

type Database = CloudBaseF09TransactionDatabase<SelectionTransaction>;
type Ledger = { readonly directory: string; readonly clock: () => number };
type Permit = {
  directory: string; entry: TrialRequest; send: TrialSend; hash: string;
  trial: SingleRepairTradeTrial;
  claimed: boolean; known: boolean;
};
const permits = new AsyncLocalStorage<Permit>();

function assertPending(permit: Permit) {
  const state = singleTrade.readLedger(permit.directory);
  if (state.hash !== permit.hash || state.tradeId !== permit.entry.tradeId ||
    !state.pending.some(item => item.id === permit.entry.id)) throw new Error('REPAIR_TRIAL_RESERVATION_LOST');
}

function transactionDatabase(database: Database, directory: string): Database {
  return {
    async startTransaction() {
      const permit = permits.getStore();
      if (!permit?.claimed || permit.directory !== directory) throw new Error('REPAIR_TRIAL_UNRESERVED');
      const send = async <T>(action: Parameters<TrialSend>[0], transport: () => Promise<T>) =>
        (await permit.send(action, () => {
          assertPending(permit);
          return transport();
        })).result;
      const tx = await send('start', () => database.startTransaction());
      const deny = async () => { throw new Error('REPAIR_TRIAL_ACTION_DENIED'); };
      return {
        getTransactionId: () => tx.getTransactionId(),
        get commited() { return tx.commited; },
        get aborted() { return tx.aborted; },
        commit: () => send('commit', () => tx.commit()),
        rollback: () => send('rollback', () => tx.rollback()),
        collection: name => ({
          add: data => send('write', () => {
            if (Array.isArray(data) || !('_id' in data) || typeof data._id !== 'string') throw new Error('REPAIR_TRIAL_SINGLE_ROW');
            return tx.collection(name).add(data);
          }),
          doc: id => ({
            get: () => send('read', () => tx.collection(name).doc(id).get()),
            update: data => send('write', () => tx.collection(name).doc(id).update(data)),
            set: deny,
            remove: deny,
          }),
        }),
      };
    },
  };
}

/** Local launcher only. The SDK sender is never passed to the caller or supplied by an event. */
export function singleTradeHost(database: Database, trial: SingleRepairTradeTrial, ledger?: Ledger) {
  if (!ledger || typeof ledger.directory !== 'string' || !ledger.directory.trim() || typeof ledger.clock !== 'function') {
    throw new Error('REPAIR_TRIAL_LEDGER_REQUIRED');
  }
  const directory = resolve(ledger.directory);
  const clock = ledger.clock;
  const runTrial = (requests: readonly TrialRequest[], invoke: (entry: TrialRequest) => Promise<void>) =>
    singleTrade.runSynthetic(directory, clock, requests, async (entry, send) => {
      const { hash } = singleTrade.readLedger(directory);
      const permit = { directory, entry, send, hash, trial, claimed: false, known: false };
      await permits.run(permit, () => invoke(entry));
      return permit.known ? 'known' : 'unknown';
    });

  async function enter<T>(id: unknown, role: 'A' | 'B' | 'R', invoke: () => Promise<T>, denied: T): Promise<T> {
    const permit = permits.getStore();
    if (!permit || permit.claimed || permit.directory !== directory) return denied;
    if (permit.trial.feeId !== trial.feeId || permit.trial.publisherId !== trial.publisherId ||
      permit.trial.applicantId !== trial.applicantId || permit.trial.requestId !== trial.requestId ||
      permit.trial.operationKey !== trial.operationKey || permit.trial.tradeId !== trial.tradeId) return denied;
    const { entry } = permit;
    const { original } = entry;
    if (entry.id !== id || entry.tradeId !== trial.tradeId || !original) return denied;
    if (role === 'B') {
      if (entry.phase !== 1 || entry.kind !== 'mutation' || original.subject !== 'scheduler' ||
        original.operation !== 'job.formCommission' || original.key !== id) return denied;
    } else {
      if (original.subject !== trial.applicantId || original.operation !== 'fee.decide' || original.key !== trial.operationKey) return denied;
      if (role === 'A' && (entry.kind !== 'mutation' || entry.phase !== 1 || id !== trial.requestId)) return denied;
      if (role === 'R' && (entry.kind !== 'read' || entry.phase !== 2 || original.id !== trial.requestId)) return denied;
    }
    permit.claimed = true;
    assertPending(permit);
    const result = await invoke();
    permit.known = typeof result === 'object' && result !== null && 'status' in result &&
      ['succeeded', 'deferred', 'rejected'].some(status => status === result.status);
    return result;
  }
  return { database: transactionDatabase(database, directory), runTrial, enter };
}
