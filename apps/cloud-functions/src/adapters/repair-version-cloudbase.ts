import type { RepairVersionPorts } from '../../../../packages/shared/src/application/repair-request-version';
import { publicRepairRevision, readCurrentRepairVersion } from '../../../../packages/shared/src/application/repair-request-version';
import { readCloudBaseTransactionDocument, type CloudBaseTransactionDocumentPort, type CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import type { RepairApplicationVersionPorts } from '../../../../packages/shared/src/application/repair-application-version';

/** Explicit candidate mapping. No default production names or trusted resolver. */
export interface RepairVersionCollections {
  readonly revisions: string;
  readonly rounds: string;
  readonly applicationRevisions?: string;
}

export function createCloudBaseRepairApplicationVersionPorts<T extends CloudBaseTransactionDocumentPort>(
  applications: string, applicationRevisions: string,
): RepairApplicationVersionPorts<T> {
  if (![applications, applicationRevisions].every((name) => typeof name === 'string' && !!name && name.trim() === name)
    || applications === applicationRevisions) throw new Error('REPAIR_INVALID_APPLICATION_COLLECTIONS');
  return {
    readApplication: (tx, id) => readCloudBaseTransactionDocument(tx, applications, id),
    readRevision: (tx, id) => readCloudBaseTransactionDocument(tx, applicationRevisions, id),
    async createRevision(tx, id, row) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(applicationRevisions).add({ ...row, _id: id }), 'transaction');
      if (receipt.documentId !== id) throw new Error('REPAIR_UNCONFIRMED_APPLICATION_REVISION');
    },
    async updateApplication(tx, id, row) {
      const result = await tx.collection(applications).doc(id).update(row);
      if (typeof result !== 'object' || result === null || !('updated' in result) || result.updated !== 1
        || ('code' in result && result.code)) throw new Error('REPAIR_UNCONFIRMED_APPLICATION_UPDATE');
    },
  };
}

export function createCloudBaseRepairVersionReadPorts<T extends CloudBaseDocumentReadPort>(collections: RepairVersionCollections) {
  const names = [collections.revisions, collections.rounds, ...(collections.applicationRevisions === undefined ? [] : [collections.applicationRevisions])];
  if (names.some((name) => typeof name !== 'string' || !name || name.trim() !== name)
    || new Set(names).size !== names.length) throw new Error('REPAIR_INVALID_VERSION_COLLECTIONS');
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
