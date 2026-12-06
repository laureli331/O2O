import {
  createCloudBaseErrandPublication,
  type CloudBasePublicationTransaction,
  type ErrandPublicationCollections,
} from '../adapters/errand-cloudbase-publication';
import type { CloudBaseF09TransactionDatabase } from '../adapters/private-address-book-cloudbase-transaction-runner';
import {
  createErrandPublicationEventHandler,
  type ErrandPublicationEventDependencies,
} from './errand-publication-event';

interface F04PublicationDatabase<T extends CloudBasePublicationTransaction> extends CloudBaseF09TransactionDatabase<T> {
  collection(name: string): { doc(id: string): { get(): Promise<unknown> } };
}

export function createF04PublicationMain<T extends CloudBasePublicationTransaction>(
  database: F04PublicationDatabase<T>,
  collections: ErrandPublicationCollections,
  dependencies: ErrandPublicationEventDependencies<T>,
) {
  const { expectedWechatAppId } = dependencies;
  if (typeof expectedWechatAppId !== 'string' || !/^wx[0-9a-f]{16}$/.test(expectedWechatAppId)) {
    throw new Error('F04_PUBLICATION_INVALID_WECHAT_APP_ID');
  }
  const service = createCloudBaseErrandPublication(database, collections);
  return createErrandPublicationEventHandler(service, dependencies);
}
