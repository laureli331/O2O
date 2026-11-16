import type { Db } from '@cloudbase/database';
import { sha256Utf8Hex } from '../adapters/sha256-utf8';
import { createCloudBasePrivateAddressBookDocumentReader } from '../adapters/private-address-book-cloudbase-document-reader';
import { createCloudBasePrivateAddressBookTransactionOperations } from '../adapters/private-address-book-cloudbase-transaction-operations';
import {
  createCloudBasePrivateAddressBookTransactionRunner,
  type CloudBaseF09Transaction,
} from '../adapters/private-address-book-cloudbase-transaction-runner';
import type { CloudBaseTransactionDocumentPort } from '../adapters/private-address-book-cloudbase-transaction-document-reader';
import { createF09TestFunctionUrlHandler } from './f09-test-function-url';

type F09CloudBaseTransaction = CloudBaseF09Transaction & CloudBaseTransactionDocumentPort;
type F09CloudBaseDatabase = Pick<Db, 'collection'> & {
  startTransaction(): Promise<F09CloudBaseTransaction>;
};

/**
 * Composes the local F09 test handler with the pinned CloudBase Node SDK database surface.
 * This composition does not authenticate callers; deployment requires an SCF event function
 * whose Function URL uses CAM authentication and the separately reviewed test-only role.
 */
export function createF09CloudBaseFunctionUrlHandler(
  database: F09CloudBaseDatabase,
  createAddressCreatedAtMs: () => number = Date.now,
): ReturnType<typeof createF09TestFunctionUrlHandler<F09CloudBaseTransaction>> {
  const readDocument = createCloudBasePrivateAddressBookDocumentReader(database);
  const transactionRunner = createCloudBasePrivateAddressBookTransactionRunner(database);
  const transactionOperations = createCloudBasePrivateAddressBookTransactionOperations();

  return createF09TestFunctionUrlHandler({
    ...transactionOperations,
    runAtomic: transactionRunner,
    sha256Utf8Hex,
    createAddressCreatedAtMs,
    readIdempotencyDocument: readDocument,
  });
}
