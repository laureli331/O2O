import type { WithdrawalNoticePorts } from '../../../../packages/shared/src/application/repair-withdrawal-notice';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { readCloudBaseTransactionDocument, type CloudBaseTransactionDocumentPort } from './private-address-book-cloudbase-transaction-document-reader';
import { createCloudBasePrivateAddressBookTransactionRunner, type CloudBaseF09Transaction, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';

export interface WithdrawalNoticeCollections {
  readonly demands: string;
  readonly applications: string;
  readonly applicationRevisions: string;
  readonly revisions: string;
  readonly rounds: string;
  readonly outbox: string;
  readonly notices: string;
}

/** Candidate mapping only. No collection names or credentials are inferred. */
export function createCloudBaseWithdrawalNoticePorts<T extends CloudBaseF09Transaction & CloudBaseTransactionDocumentPort>(
  database: CloudBaseF09TransactionDatabase<T>, c: WithdrawalNoticeCollections,
  sha256: (value: string) => string, now: () => number,
): WithdrawalNoticePorts<T> {
  const names = Object.values(c);
  if (names.length !== 7 || names.some(n => typeof n !== 'string' || !n || n.trim() !== n)
    || new Set(names).size !== names.length) throw new Error('WITHDRAW_NOTICE_INVALID_COLLECTIONS');
  const run = createCloudBasePrivateAddressBookTransactionRunner(database);
  const read = (tx: T, collection: string, id: string) => readCloudBaseTransactionDocument(tx, collection, id);
  return {
    sha256, now, runAtomic: run, runReadOnly: run,
    readIntent: (tx, id) => read(tx, c.outbox, id),
    readApplication: (tx, id) => read(tx, c.applications, id),
    readApplicationRevision: (tx, id) => read(tx, c.applicationRevisions, id),
    readDemand: (tx, id) => read(tx, c.demands, id),
    readRound: (tx, id) => read(tx, c.rounds, id),
    readDemandRevision: (tx, id) => read(tx, c.revisions, id),
    readNotice: (tx, id) => read(tx, c.notices, id),
    async createNotice(tx, id, row) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(c.notices).add({ ...row, _id: id }), 'transaction');
      if (receipt.documentId !== id) throw new Error('WITHDRAW_NOTICE_UNCONFIRMED_ADD');
    },
    async markDelivered(tx, id, at) {
      const current = await read(tx, c.outbox, id);
      if (current?._id !== id || current.state !== 'pending' || current.eventType !== 'application-withdrawn') {
        throw new Error('WITHDRAW_NOTICE_UNCONFIRMED_INTENT');
      }
      const result = await tx.collection(c.outbox).doc(id).update({ state: 'delivered', deliveredAtMs: at });
      if (typeof result !== 'object' || result === null || !('updated' in result) || result.updated !== 1
        || ('code' in result && result.code)) throw new Error('WITHDRAW_NOTICE_UNCONFIRMED_UPDATE');
    },
  };
}
