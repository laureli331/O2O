import type { RepairVersionPorts } from '../../../../packages/shared/src/application/repair-request-version';
import { publicRepairRevision, readCurrentRepairVersion } from '../../../../packages/shared/src/application/repair-request-version';
import { readCloudBaseTransactionDocument, type CloudBaseTransactionDocumentPort, type CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';

/** Explicit candidate mapping. No default production names or trusted resolver. */
export interface RepairVersionCollections { readonly revisions: string; readonly rounds: string }

export function createCloudBaseRepairVersionReadPorts<T extends CloudBaseDocumentReadPort>(collections: RepairVersionCollections) {
  if ([collections.revisions, collections.rounds].some((name) => typeof name !== 'string' || !name || name.trim() !== name)
    || collections.revisions === collections.rounds) throw new Error('REPAIR_INVALID_VERSION_COLLECTIONS');
  return {
    readRevision: (tx: T, id: string) => readCloudBaseTransactionDocument(tx, collections.revisions, id),
    readRound: (tx: T, id: string) => readCloudBaseTransactionDocument(tx, collections.rounds, id),
  };
}

export function createCloudBaseRepairVersionPorts<T extends CloudBaseTransactionDocumentPort>(
  collections: RepairVersionCollections,
  resolvePublicationFacts: RepairVersionPorts<T>['resolvePublicationFacts'],
): RepairVersionPorts<T> {
  const reads = createCloudBaseRepairVersionReadPorts<T>(collections);
  async function create(tx: T, name: string, id: string, row: object) {
    const receipt = requireSingleDocumentAddReceipt(await tx.collection(name).add({ ...row, _id: id }), 'transaction');
    if (receipt.documentId !== id) throw new Error('REPAIR_UNCONFIRMED_VERSION_ADD');
  }
  return { resolvePublicationFacts, ...reads,
    createRevision: (tx, id, row) => create(tx, collections.revisions, id, row),
    createRound: (tx, id, row) => create(tx, collections.rounds, id, row),
  };
}

/** The caller supplies an authorized read-only view. Only approved public fields are returned. */
export async function readCloudBasePublicRepairDetail<T extends CloudBaseDocumentReadPort>(
  tx: T, demandCollection: string, demandId: string, versions: Pick<RepairVersionPorts<T>, 'readRevision' | 'readRound'>,
) {
  const demand = await readCloudBaseTransactionDocument(tx, demandCollection, demandId);
  if (demand?._id !== demandId || demand.status !== 'open') return null;
  const current = await readCurrentRepairVersion(tx, demand, versions);
  return current ? publicRepairRevision(current.revision) : null;
}
