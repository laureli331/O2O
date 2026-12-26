import type { RequestSelectionWritePorts } from '../../../../packages/shared/src/application/request-selection-service';
import { createRequestSelectionRoundDocumentId } from '../../../../packages/shared/src/contracts/idempotency';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import type { CloudBaseF09Transaction } from './private-address-book-cloudbase-transaction-runner';
import type { IdempotencySha256Utf8Hex } from '../../../../packages/shared/src/contracts/idempotency';

type SelectedTrade = Parameters<RequestSelectionWritePorts<CloudBaseF09Transaction>['insertTrade']>[1];
type TransactionWithAdd = CloudBaseF09Transaction & {
  collection(name: string): { add(data: object): Promise<unknown> };
};

export function createCloudBaseRequestSelectionTradeInsert(collection: string, sha256Utf8Hex: IdempotencySha256Utf8Hex) {
  if (typeof collection !== 'string' || collection.length === 0 || collection.trim() !== collection) {
    throw new Error('SELECTION_INVALID_TRADE_COLLECTION');
  }
  return async (transaction: TransactionWithAdd, trade: SelectedTrade): Promise<string> => {
    const key = createRequestSelectionRoundDocumentId(trade.objectId, trade.round, sha256Utf8Hex);
    if (!key.ok) throw new Error('SELECTION_INVALID_TRADE_KEY');
    const result: unknown = await transaction.collection(collection).add({ ...trade, _id: key.documentId,
      ...(trade.roundId ? { version: 1 } : {}) });
    const receipt = requireSingleDocumentAddReceipt(result, 'transaction');
    if (receipt.documentId !== key.documentId) throw new Error('SELECTION_TRADE_UNCONFIRMED');
    return key.documentId;
  };
}
