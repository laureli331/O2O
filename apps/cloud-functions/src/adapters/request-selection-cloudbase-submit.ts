import type { RequestSelectionWritePorts } from '../../../../packages/shared/src/application/request-selection-service';
import { submitRequestSelection } from '../../../../packages/shared/src/application/request-selection-service';
import type { CloudBaseF09Transaction } from './private-address-book-cloudbase-transaction-runner';
import type { CloudBaseTransactionDocumentPort } from './private-address-book-cloudbase-transaction-document-reader';
import { createCloudBaseRequestSelectionTradeInsert } from './request-selection-cloudbase-trade';
import { createCloudBaseRequestSelectionReceiptInsert, readCloudBaseRequestSelectionReceipt } from './request-selection-cloudbase-receipt';
import type { IdempotencySha256Utf8Hex } from '../../../../packages/shared/src/contracts/idempotency';

export type SelectionTransaction = CloudBaseF09Transaction & CloudBaseTransactionDocumentPort;
export type SelectionSubmitPorts = Omit<RequestSelectionWritePorts<SelectionTransaction>, 'insertTrade' | 'insertOriginal' | 'readOriginalForWrite'>;

/** Offline/local wiring only. This factory does not create a callable cloud entrypoint. */
export function createCloudBaseRequestSelectionSubmit(sha256Utf8Hex: IdempotencySha256Utf8Hex, injected: SelectionSubmitPorts) {
  const insertTrade = createCloudBaseRequestSelectionTradeInsert('sp08_selection_trades', sha256Utf8Hex);
  const insertOriginal = createCloudBaseRequestSelectionReceiptInsert('sp08_selection_receipts');
  return (input: unknown) => submitRequestSelection(input, {
    ...injected,
    insertTrade,
    insertOriginal,
    readOriginalForWrite: readCloudBaseRequestSelectionReceipt,
  });
}
