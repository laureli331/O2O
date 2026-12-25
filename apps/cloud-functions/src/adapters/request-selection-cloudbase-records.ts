import { evaluateAccountQualification } from '../../../../packages/shared/src/contracts/account-qualification';
import { formatCnyFen, isCnyFen } from '../../../../packages/shared/src/contracts/money';
import {
  readCloudBaseTransactionDocument,
  type CloudBaseDocumentReadPort,
} from './private-address-book-cloudbase-transaction-document-reader';
import type { SelectionSubmitPorts, SelectionTransaction } from './request-selection-cloudbase-submit';
import { readCurrentRepairVersion } from '../../../../packages/shared/src/application/repair-request-version';
import { createCloudBaseRepairVersionReadPorts, type RepairVersionCollections } from './repair-version-cloudbase';
import { matchesRepairApplicationRevision } from '../../../../packages/shared/src/application/repair-application-version';
import { sha256Utf8Hex } from './sha256-utf8';

export const localTx02SelectionCollections = {
  demands: 'sp08_tx02_local_demands',
  applications: 'sp08_tx02_local_applications',
} as const;

const ownershipFields = { _id: true, ownerAccountId: true } as const;
const demandFields = { ...ownershipFields, kind: true, status: true, round: true, version: true,
  timeVersion: true, serviceStartsAtEpochMs: true, serviceExpiresAtEpochMs: true, serviceFeeFen: true,
  activeRevisionId: true, currentRoundId: true, repairApplicationKeyVersion: true } as const;
const applicationFields = { _id: true, objectId: true, round: true, applicantAccountId: true, status: true,
  acceptedDemandVersion: true, acceptedTimeVersion: true, acceptedServiceFeeFen: true,
  roundId: true, acceptedDemandRevisionId: true, activeRevisionId: true, version: true } as const;

type Demand = NonNullable<Awaited<ReturnType<SelectionSubmitPorts['readDemandForWrite']>>>;

/** Candidate records for offline integration with SP15 and SP16. */
export function createLocalCloudBaseSelectionRecords(
  readQualification: (transaction: SelectionTransaction, accountId: string) => Promise<unknown>,
  repairCollections?: RepairVersionCollections,
) {
  const versions = repairCollections ? createCloudBaseRepairVersionReadPorts<SelectionTransaction>(repairCollections) : null;
  const { demands, applications } = localTx02SelectionCollections;
  const readOwnedFields = async (view: CloudBaseDocumentReadPort, objectId: string) => {
    const row = await readCloudBaseTransactionDocument(view, demands, objectId, ownershipFields);
    return row?._id === objectId && identifier(row.ownerAccountId) ? { objectId, ownerAccountId: row.ownerAccountId } : null;
  };

  async function readDemand(transaction: SelectionTransaction, objectId: string) {
    const row = await readCloudBaseTransactionDocument(transaction, demands, objectId, demandFields);
    if (row?._id !== objectId || (row.kind !== 'repair' && row.kind !== 'errand') || !identifier(row.ownerAccountId)
      || !positiveInteger(row.round) || !positiveInteger(row.version)) return null;
    return { objectId, ownerAccountId: row.ownerAccountId, round: row.round, version: row.version,
      openForSelection: row.status === 'open', kind: row.kind, timeVersion: row.timeVersion,
      serviceStartsAtEpochMs: row.serviceStartsAtEpochMs, serviceExpiresAtEpochMs: row.serviceExpiresAtEpochMs,
      serviceFeeFen: row.serviceFeeFen };
  }

  async function readApplication(transaction: SelectionTransaction, demand: Demand, id: string) {
    const row = await readCloudBaseTransactionDocument(transaction, applications, id, applicationFields);
    if (row?._id !== id || row.objectId !== demand.objectId || row.round !== demand.round || row.status !== 'active'
      || !identifier(row.applicantAccountId) || !positiveInteger(row.acceptedDemandVersion) || !positiveInteger(row.acceptedTimeVersion)) return null;
    return { _id: id, applicationId: id, applicantAccountId: row.applicantAccountId, acceptedDemandVersion: row.acceptedDemandVersion,
      acceptedTimeVersion: row.acceptedTimeVersion, acceptedServiceFeeFen: row.acceptedServiceFeeFen,
      roundId: row.roundId, acceptedDemandRevisionId: row.acceptedDemandRevisionId,
      activeRevisionId: row.activeRevisionId, version: row.version };
  }

  return {
    readDemandForQuery: readOwnedFields,
    readDemandForWrite: readDemand,
    async readSelectionFacts(transaction, demand, applicationId) {
      const current = await readDemand(transaction, demand.objectId);
      if (!current || !sameOpenDemand(current, demand) || (current.kind !== 'repair' && current.kind !== 'errand')
        || !positiveInteger(current.timeVersion) || !positiveInteger(current.serviceStartsAtEpochMs)
        || !positiveInteger(current.serviceExpiresAtEpochMs)) return null;
      const application = await readApplication(transaction, demand, applicationId);
      if (!application || !evaluateAccountQualification(application.applicantAccountId,
        await readQualification(transaction, application.applicantAccountId)).qualified) return null;
      let repairLinks: { repairRoundId: string; repairDemandRevisionId: string; repairApplicationRevisionId: string; repairApplicationVersion: number } | undefined;
      if (current.kind === 'repair') {
        const row = await readCloudBaseTransactionDocument(transaction, demands, demand.objectId, demandFields);
        const version = versions && await readCurrentRepairVersion(transaction, row, versions);
        if (!version || row?.repairApplicationKeyVersion !== 1 || !repairCollections?.applicationRevisions || !positiveInteger(application.version) || typeof application.activeRevisionId !== 'string'
          || application.roundId !== version.round._id || application.acceptedDemandRevisionId !== version.revision._id) return null;
        const applicationRevision = await readCloudBaseTransactionDocument(transaction, repairCollections.applicationRevisions, application.activeRevisionId);
        if (!matchesRepairApplicationRevision(application, applicationRevision, sha256Utf8Hex)
          || applicationRevision.revision !== application.version
          || (applicationRevision.action !== 'submit' && applicationRevision.action !== 'reapply')
          || applicationRevision.priceVersion !== version.revision.priceVersion) return null;
        repairLinks = { repairRoundId: String(version.round._id), repairDemandRevisionId: String(version.revision._id),
          repairApplicationRevisionId: application.activeRevisionId, repairApplicationVersion: application.version };
      }

      const facts = {
        demandId: demand.objectId, applicationDemandId: demand.objectId, demandKind: current.kind,
        applicationId, applicationActorId: application.applicantAccountId, applicationIsActive: true,
        demandVersion: current.version, timeVersion: current.timeVersion,
        applicationAcceptedDemandVersion: application.acceptedDemandVersion,
        applicationAcceptedTimeVersion: application.acceptedTimeVersion,
        serviceStartsAtEpochMs: current.serviceStartsAtEpochMs, serviceExpiresAtEpochMs: current.serviceExpiresAtEpochMs,
        ...repairLinks,
      };
      if (current.kind === 'repair') return facts;
      if (!isCnyFen(current.serviceFeeFen) || !isCnyFen(application.acceptedServiceFeeFen)) return null;
      return { ...facts, errandFeeYuan: formatCnyFen(current.serviceFeeFen), acceptedErrandFeeYuan: formatCnyFen(application.acceptedServiceFeeFen) };
    },
    async selectDemandIfCurrent(transaction, demand) {
      const current = await readDemand(transaction, demand.objectId);
      if (!current || !sameOpenDemand(current, demand)) return 0;
      return updatedRows(await transaction.collection(demands).doc(demand.objectId)
        .update({ status: 'selected', version: demand.version + 1 }));
    },
    async selectApplicationIfCurrent(transaction, demand, facts) {
      const current = await readApplication(transaction, demand, facts.applicationId);
      if (!current || current.applicantAccountId !== facts.applicationActorId
        || current.acceptedDemandVersion !== facts.applicationAcceptedDemandVersion
        || current.acceptedTimeVersion !== facts.applicationAcceptedTimeVersion
        || (facts.demandKind === 'errand' && (!isCnyFen(current.acceptedServiceFeeFen)
          || formatCnyFen(current.acceptedServiceFeeFen) !== facts.acceptedErrandFeeYuan))) return 0;
      if (facts.demandKind === 'repair') {
        if (!repairCollections?.applicationRevisions || !positiveInteger(current.version)
          || current.version !== facts.repairApplicationVersion || typeof current.activeRevisionId !== 'string'
          || current.activeRevisionId !== facts.repairApplicationRevisionId) return 0;
        const row = await readCloudBaseTransactionDocument(transaction, demands, demand.objectId, demandFields);
        // The demand status has already changed in this transaction. The round remains open until this update.
        const version = versions && await readCurrentRepairVersion(transaction, row, versions);
        if (!version || row?.repairApplicationKeyVersion !== 1 || current.roundId !== version.round._id || current.acceptedDemandRevisionId !== version.revision._id
          || !repairCollections) return 0;
        const revision = await readCloudBaseTransactionDocument(transaction, repairCollections.applicationRevisions, current.activeRevisionId);
        if (!matchesRepairApplicationRevision(current, revision, sha256Utf8Hex) || revision.revision !== current.version
          || (revision.action !== 'submit' && revision.action !== 'reapply') || revision.priceVersion !== version.revision.priceVersion) return 0;
        const changed = updatedRows(await transaction.collection(repairCollections.rounds).doc(String(version.round._id))
          .update({ state: 'selected', selectedApplicationId: facts.applicationId, version: Number(version.round.version) + 1 }));
        if (changed !== 1) return 0;
      }
      return updatedRows(await transaction.collection(applications).doc(facts.applicationId).update({ status: 'selected' }));
    },
  } satisfies Pick<SelectionSubmitPorts, 'readDemandForWrite' | 'readSelectionFacts' | 'selectDemandIfCurrent' | 'selectApplicationIfCurrent'> & {
    readDemandForQuery: typeof readOwnedFields;
  };
}

function sameOpenDemand(current: Demand, expected: Demand) {
  return current.openForSelection && current.ownerAccountId === expected.ownerAccountId
    && current.round === expected.round && current.version === expected.version;
}

function updatedRows(reply: unknown) {
  return typeof reply === 'object' && reply !== null && !Array.isArray(reply)
    && !('code' in reply && reply.code) && 'updated' in reply ? reply.updated : 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
