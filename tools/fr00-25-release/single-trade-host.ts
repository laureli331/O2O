import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import { singleTrade, type TrialAnchor, type TrialRequest, type TrialSend } from '../fr00-99-repair-budget.cjs';
import type { SelectionTransaction } from '../../apps/cloud-functions/src/adapters/request-selection-cloudbase-submit';
import type { CloudBaseF09TransactionDatabase } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import type { SingleRepairTradeTrial } from '../../packages/shared/src/application/repair-fee';

type Database = CloudBaseF09TransactionDatabase<SelectionTransaction>;
export type TrialLedger = { readonly directory: string; readonly clock: () => number; readonly anchor: TrialAnchor };
type Permit = {
  directory: string; entry: TrialRequest; send: TrialSend; anchor: TrialAnchor;
  trial: SingleRepairTradeTrial;
  claimed: boolean; known: boolean;
};
const permits = new AsyncLocalStorage<Permit>();

function transactionDatabase(database: Database, directory: string, anchor: TrialAnchor): Database {
  return {
    async startTransaction() {
      const permit = permits.getStore();
      if (!permit?.claimed || permit.directory !== directory || permit.anchor !== anchor) throw new Error('REPAIR_TRIAL_UNRESERVED');
      const send = async <T>(action: Parameters<TrialSend>[0], transport: () => Promise<T>) =>
        (await permit.send(action, transport)).result;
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
export function singleTradeHost(database: Database, trial: SingleRepairTradeTrial, ledger?: TrialLedger) {
  if (!ledger || typeof ledger.directory !== 'string' || !ledger.directory.trim() || typeof ledger.clock !== 'function' ||
    typeof ledger.anchor?.read !== 'function' || typeof ledger.anchor.advance !== 'function') {
    throw new Error('REPAIR_TRIAL_LEDGER_REQUIRED');
  }
  const directory = resolve(ledger.directory);
  const { clock, anchor } = ledger;
  const runTrial = (requests: readonly TrialRequest[], invoke: (entry: TrialRequest) => Promise<void>) =>
    singleTrade.runSynthetic(directory, clock, requests, async (entry, send) => {
      const permit = { directory, entry, send, anchor, trial, claimed: false, known: false };
      await permits.run(permit, () => invoke(entry));
      return permit.known ? 'known' : 'unknown';
    }, anchor);

  async function enter<T>(id: unknown, role: 'A' | 'B' | 'R', invoke: () => Promise<T>, denied: T): Promise<T> {
    const permit = permits.getStore();
    if (!permit || permit.claimed || permit.directory !== directory || permit.anchor !== anchor) return denied;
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
  return { database: transactionDatabase(database, directory, anchor), runTrial, enter };
}
