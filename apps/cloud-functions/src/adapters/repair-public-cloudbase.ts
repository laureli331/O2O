import { createErrandRatingPublication, type ErrandPublicationPorts } from '../../../../packages/shared/src/application/errand-rating-publication';
import { parseCommandEnvelope } from '../../../../packages/shared/src/contracts/command';
import { createErrandRatingService } from '../../../../packages/shared/src/application/errand-rating';
import type { ErrandRatingPorts } from '../../../../packages/shared/src/application/errand-rating';
import { createErrandRatingReply } from '../../../../packages/shared/src/application/errand-rating-reply';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createRepairProofUpload, type RepairProofUpload } from '../../../../packages/shared/src/application/repair-proof-upload';
import { createBoundedPrivateFileReader } from './bounded-private-file-reader';
import { createRepairProofAccess, type RepairProofFiles } from '../../../../packages/shared/src/application/repair-proof-access';
import { createRepairPublicGateway, policyMatches, rejectRepairPublic, type RepairPublicGatewayPorts } from '../../../../packages/shared/src/application/repair-public-gateway';
import { parseRepairPublicCommand, parseRepairContactQuery, parseRepairFeeRequest } from '../../../../packages/shared/src/contracts/repair-public-command';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';
import { resolveAccountIdentity } from '../../../../packages/shared/src/application/resolve-account-identity';
import { readRepairDetail } from '../../../../packages/shared/src/application/repair-detail';
import { updateRepairApplication } from '../../../../packages/shared/src/application/repair-application-update';
import { runNewQualifiedRequestCommand } from '../../../../packages/shared/src/application/run-new-qualified-request-command';
import { persistNewRequestCommand } from '../../../../packages/shared/src/application/request-write-service';
import { createCloudBaseRequestWritePorts } from './request-writes-cloudbase';
import { createCloudBaseRequestSelectionSubmit, type SelectionTransaction } from './request-selection-cloudbase-submit';
import { createLocalCloudBaseSelectionRecords, localTx02SelectionCollections } from './request-selection-cloudbase-records';
import { createLocalSelectionEffects, readLocalSelectionGrant, insertRepairLifecycleNotice, insertRepairFeeNotice, insertRepairProposalNotice, insertErrandObjectionNotice, localTx02EffectsCollections } from './request-selection-cloudbase-effects';
import { createRepairLifecycle, type RepairLifecycleFacts } from '../../../../packages/shared/src/application/repair-lifecycle';
import { claimAccountWriteControl } from '../../../../packages/shared/src/application/claim-account-write-control';
import { createRepairFeeService, trialDecisionSnapshot, type RepairFeePorts, type SingleRepairTradeTrial } from '../../../../packages/shared/src/application/repair-fee';
import { createLinkedRepairProposal, createRepairProposalWithdrawal, RepairProofRejected, type LinkedProposalPorts } from '../../../../packages/shared/src/application/repair-linked-proposal';
import { createCloudBaseSp09AccountAccess, sp09IdentityCollections } from './identity-withdrawal-cloudbase';
import { createCloudBasePrivateAddressBookTransactionRunner, CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';
import { readCloudBaseTransactionDocument } from './private-address-book-cloudbase-transaction-document-reader';
import { readVerifiedInvocationIdentity } from '../entrypoints/verified-invocation-identity';
import { captureRepairFirstFeeAtEnd, createRepairFeeObjection, supplementId, supplementRow, supplementSnapshot, supplementTime,
  type RepairSupplementOrdering, type RepairSupplementStore } from '../../../../packages/shared/src/application/repair-supplement';
import { createRepairSupplementScan, discoverRepairScanItem, inspectRepairScanItem, parseRepairScanInput,
  validRepairScanCheckpoint, type RepairScanSource } from '../../../../packages/shared/src/application/repair-supplement-scan';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { parseRepairOrdersQuery, parseRepairTradeQuery } from '../../../../packages/shared/src/contracts/repair-public-command';
import { readRepairTradeDetail } from '../../../../packages/shared/src/application/repair-trade-detail';
import { readErrandTradeDetail, readErrandTradeContact } from '../../../../packages/shared/src/application/errand-trade-read';
import { readRepairOrders } from '../../../../packages/shared/src/application/repair-orders';
import { createAccountCursor, readAccountRowIds } from './notification-inbox-cloudbase';
import { readErrandRoster } from '../../../../packages/shared/src/application/errand-roster';
import { createErrandRosterCommands } from '../../../../packages/shared/src/application/errand-roster-command';
import { createErrandPublicEntry, type ErrandCatalogResolver } from '../../../../packages/shared/src/application/errand-public-entry';
import { createErrandReopen } from '../../../../packages/shared/src/application/errand-reopen';
import { createErrandObjectionService } from '../../../../packages/shared/src/application/errand-objection';
import { createErrandCommissionService, createErrandReviewEligibility, verifiedErrandPerson,
  type ErrandAccountingPorts } from '../../../../packages/shared/src/application/errand-accounting';
import { billingMonth } from '../../../../packages/shared/src/application/errand-billing';
import { readErrandTradeBinding } from '../../../../packages/shared/src/application/errand-trade-read';
import { createLocalErrandBilling, type LocalBillingMapping } from './errand-billing-local';
import type { WebCreditSession } from '../../../../packages/shared/src/application/errand-case-credit-approval';
import type { ErrandPublicPublication } from '../../../../packages/shared/src/contracts/errand-public-command';

type WriteArguments = Parameters<typeof createCloudBaseRequestWritePorts<SelectionTransaction>>;
export type RepairPublicTrustedPorts = Pick<RepairPublicGatewayPorts<SelectionTransaction>,
  'catalog' | 'profile' | 'policy' | 'createTerms' | 'readTerms' | 'readContactVersion' | 'readVerifiedContact' | 'readObjection'> & {
    readonly catalogLabels?: (tx: SelectionTransaction, communityId: string, categoryId: string) => Promise<unknown>;
    readonly readApplicantContext?: (tx: SelectionTransaction, accountId: string) => Promise<unknown>;
    readonly errandCatalog?: ErrandCatalogResolver<SelectionTransaction>;
    /** Local candidate source with stable, bounded cursor ordering for due errand trade IDs. */
    readonly errandScan?: (tx: SelectionTransaction, input: { cursor: string | null; batchSize: number; at: number }) => Promise<unknown>;
    /** Local-only mappings. readPerson must verify the current identity check and protected person key. */
    readonly errandAccounting?: {
      readonly commissions: string;
      readonly reviews: string;
      readonly readPerson: (tx: SelectionTransaction, accountId: string) => Promise<unknown>;
    };
    /** Explicit local-only billing collections. Production mappings remain unverified. */
    readonly errandBilling?: LocalBillingMapping;
    /** Explicit local admin session and transactional audit ports for case credit approval. */
    readonly errandBillingAdmin?: Pick<ErrandPublicationPorts<SelectionTransaction>, 'readReviewer' | 'appendAudit'>
      & { readonly web?: WebCreditSession<SelectionTransaction> };
    /** Explicit local mappings for first ratings. No production collection mapping is implied. */
    readonly errandRatings?: {
      readonly ratings: string; readonly versions: string; readonly summaries: string; readonly outbox: string;
      readonly readForEligibility: (tx: SelectionTransaction, id: string) => Promise<unknown>;
      readonly verifyImages?: (tx: SelectionTransaction, author: string, ids: readonly string[]) => Promise<boolean>;
      readonly publication?: Pick<ErrandPublicationPorts<SelectionTransaction>, 'readReviewer' | 'readSafety' | 'resolveProfile' | 'listRatings' | 'publicImage' | 'appendAudit'>;
      readonly replies?: { readonly collection: string;
        readonly latestReply: (tx: SelectionTransaction, ratingId: string) => Promise<unknown>;
        readonly mineReviews: (tx: SelectionTransaction, actor: string, side: '发出' | '收到') => Promise<readonly unknown[]> };
    };
    /** Local-only mappings for independent objection records and immutable notes. */
    readonly errandObjections?: { readonly objections: string; readonly notes: string;
      /** Complete unique lookup by eligibility ID, including unpublished submitted ratings. */
      readonly readRatingForEligibility: (tx: SelectionTransaction, eligibilityId: string) => Promise<unknown> };
    readonly readProtection?: (tx: SelectionTransaction, protectionId: string) => Promise<unknown>;
    readonly singleTradeTrial?: SingleRepairTradeTrial;
    readonly lifecycle?: RepairLifecycleFacts<SelectionTransaction> & { readonly readVerifiedInternalInvocation: (context: unknown) => unknown };
    readonly fee?: RepairFeePorts<SelectionTransaction> & { readonly proposal?: LinkedProposalPorts<SelectionTransaction> };
    readonly supplement?: {
      readonly admissions: string;
      readonly commissions: string;
      readonly objections: string;
      readonly objectionNotes: string;
      readonly updateSettlement: (tx: SelectionTransaction, tradeId: string, patch: Record<string, unknown>) => Promise<unknown>;
      readonly batch?: {
        readonly checkpoints: string;
        readonly parked: string;
        readonly ordering: RepairSupplementOrdering<SelectionTransaction>;
        readonly source: RepairScanSource<SelectionTransaction>;
      };
    };
    readonly proofFiles?: Pick<RepairProofFiles<SelectionTransaction>, 'readFile'> & {
      readonly upload?: Omit<RepairProofUpload<SelectionTransaction>, 'readFile' | 'readPrivateFile' | 'digestBytes'>;
      readonly openReadStream: Parameters<typeof createBoundedPrivateFileReader>[0];
    };
  };
export interface RepairPublicConfiguration {
  readonly orders: { readonly pageSize: number; readonly scanLimit: number; readonly cursorKey: string };
  readonly collections: WriteArguments[1]; readonly time: WriteArguments[2]; readonly sha256: WriteArguments[3];
  readonly repair: NonNullable<WriteArguments[4]>; readonly trusted: RepairPublicTrustedPorts;
  readonly expectedWechatAppId: string; readonly expectedEnvironmentId: string;
  readonly readVerifiedInvocation: (context: unknown) => unknown;
}

/** Local candidate composition. Platform trust and terms storage must be supplied explicitly. */
export function createCloudBaseRepairPublicGateway(database: CloudBaseF09TransactionDatabase<SelectionTransaction>, config: RepairPublicConfiguration) {
  const { collections: c, repair, trusted } = config;
  const lifecycle = trusted.lifecycle;
  const fee = trusted.fee;
  const errandAccounting = trusted.errandAccounting;
  const errandObjections = trusted.errandObjections;
  const errandRatings = trusted.errandRatings;
  if (errandRatings) {
    const names = [errandRatings.ratings, errandRatings.versions, errandRatings.summaries, errandRatings.outbox,
      ...(errandRatings.replies ? [errandRatings.replies.collection] : [])];
    const used = [...Object.values(c), ...Object.values(repair.collections), ...Object.values(localTx02SelectionCollections),
      ...Object.values(localTx02EffectsCollections), ...Object.values(sp09IdentityCollections),
      ...(errandAccounting ? [errandAccounting.commissions, errandAccounting.reviews] : []),
      ...(errandObjections ? [errandObjections.objections, errandObjections.notes] : [])];
    if (!errandAccounting || typeof errandRatings.readForEligibility !== 'function'
      || (errandRatings.replies && (!errandRatings.publication || typeof errandRatings.replies.latestReply !== 'function'
        || typeof errandRatings.replies.mineReviews !== 'function')) || !names.every(supplementId)
      || new Set(names).size !== names.length || names.some(name => used.includes(name)))
      throw Error('ERRAND_RATING_INVALID_CONFIGURATION');
  }
  if (errandObjections && (!lifecycle || !errandAccounting || typeof errandObjections.readRatingForEligibility !== 'function'
    || ![errandObjections.objections, errandObjections.notes].every(supplementId)
    || errandObjections.objections === errandObjections.notes || [errandObjections.objections, errandObjections.notes].some(name =>
      [...Object.values(c), ...Object.values(repair.collections), ...Object.values(localTx02SelectionCollections),
        ...Object.values(localTx02EffectsCollections), ...Object.values(sp09IdentityCollections), errandAccounting.commissions,
        errandAccounting.reviews, ...(trusted.supplement ? [trusted.supplement.admissions, trusted.supplement.commissions,
          trusted.supplement.objections, trusted.supplement.objectionNotes] : [])].includes(name)))) {
    throw Error('ERRAND_OBJECTION_INVALID_CONFIGURATION');
  }
  if (errandAccounting && (typeof errandAccounting.readPerson !== 'function'
    || ![errandAccounting.commissions, errandAccounting.reviews].every(supplementId)
    || errandAccounting.commissions === errandAccounting.reviews
    || [errandAccounting.commissions, errandAccounting.reviews].some(name =>
      [...Object.values(c), ...Object.values(repair.collections), ...Object.values(localTx02SelectionCollections),
        ...Object.values(localTx02EffectsCollections), ...Object.values(sp09IdentityCollections),
        ...(trusted.supplement ? [trusted.supplement.admissions, trusted.supplement.commissions,
          trusted.supplement.objections, trusted.supplement.objectionNotes, trusted.supplement.batch?.checkpoints,
          trusted.supplement.batch?.parked] : [])].includes(name)))) {
    throw new Error('ERRAND_ACCOUNTING_INVALID_CONFIGURATION');
  }
  const trial = trusted.singleTradeTrial && { ...trusted.singleTradeTrial };
  if (trial !== undefined && (!trial || !fee || !trusted.supplement || !lifecycle
    || ![trial.tradeId, trial.feeId, trial.publisherId, trial.applicantId, trial.operationKey, trial.requestId].every(supplementId)
    || typeof trial.decisionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(trial.decisionDigest)
    || trial.publisherId === trial.applicantId)) throw new Error('REPAIR_TRIAL_INVALID_CONFIGURATION');
  const files = trusted.proofFiles;
  const upload = files?.upload;
  if (upload !== undefined && (!upload || ![upload.createFile, upload.updateFile, upload.createGrant, upload.createScope,
    upload.enqueueCheck, upload.readCheck, upload.putPrivate, upload.inspect].every(fn => typeof fn === 'function'))) {
    throw new Error('REPAIR_PROOF_INVALID_CONFIGURATION');
  }
  const grants = fee?.proposal?.linkedWithdrawal;
  if (files !== undefined && (!files || !grants || !lifecycle || typeof files.readFile !== 'function'
    || typeof files.openReadStream !== 'function')) throw new Error('REPAIR_PROOF_INVALID_CONFIGURATION');
  // Candidate-only key. A new runtime binding invalidates every prior ticket.
  const key = files ? randomBytes(32) : undefined;
  if (fee?.proposal !== undefined && (!lifecycle || typeof fee.proposal?.readFacts !== 'function' || typeof fee.proposal?.bind !== 'function'
    || (fee.proposal.createFirst !== undefined && typeof fee.proposal.createFirst !== 'function')
    || (fee.proposal.withdrawFirst !== undefined && typeof fee.proposal.withdrawFirst !== 'function')
    || (fee.proposal.linkedWithdrawal !== undefined && (typeof fee.proposal.linkedWithdrawal?.readProofScope !== 'function'
      || typeof fee.proposal.linkedWithdrawal.readGrant !== 'function' || typeof fee.proposal.linkedWithdrawal.withdraw !== 'function')))) {
    throw new Error('REPAIR_PROPOSAL_INVALID_CONFIGURATION');
  }
  if (fee !== undefined && (!fee || ![fee.readStage, fee.readFee, fee.listFeeVersions, fee.encodeCursor, fee.decodeCursor,
    fee.readDecisionFacts, fee.applyDecision, fee.readSettlement].every(fn => typeof fn === 'function'))) {
    throw new Error('REPAIR_FEE_INVALID_CONFIGURATION');
  }
  const ordinary = fee?.proposal?.ordinary;
  if (ordinary !== undefined && (!ordinary || !grants
    || (ordinary.createStage !== undefined && typeof ordinary.createStage !== 'function')
    || ![ordinary.createFacts, ordinary.updateFacts,
    ordinary.updateScope, ordinary.updateFee, ordinary.updateGrant].every(fn => typeof fn === 'function'))) {
    throw new Error('REPAIR_FEE_INVALID_CONFIGURATION');
  }
  const supplementConfig = trusted.supplement;
  const batch = supplementConfig?.batch;
  if (supplementConfig !== undefined) {
    if (!supplementConfig || !lifecycle || !ordinary?.createStage || !fee?.proposal?.createFirst
      || typeof supplementConfig.updateSettlement !== 'function') throw new Error('REPAIR_SUPPLEMENT_INVALID_CONFIGURATION');
    const mapping = [supplementConfig.admissions, supplementConfig.commissions, supplementConfig.objections, supplementConfig.objectionNotes];
    if (batch !== undefined) {
      if (!batch || ![batch.ordering?.record, batch.ordering?.coverage, batch.source?.open, batch.source?.page,
        batch.source?.listDueReviews].every(fn => typeof fn === 'function')) throw new Error('REPAIR_SUPPLEMENT_INVALID_CONFIGURATION');
      mapping.push(batch.checkpoints, batch.parked);
    }
    const existing = new Set([...Object.values(c), ...Object.values(repair.collections), ...Object.values(localTx02SelectionCollections),
      ...Object.values(localTx02EffectsCollections), ...Object.values(sp09IdentityCollections)]);
    if (!mapping.every(name => supplementId(name) && !existing.has(name)) || new Set(mapping).size !== mapping.length) {
      throw new Error('REPAIR_SUPPLEMENT_INVALID_CONFIGURATION');
    }
  }
  if (lifecycle !== undefined && (!lifecycle || ![lifecycle.readLifecycle, lifecycle.readChange, lifecycle.updateChange,
    lifecycle.readAccountScope, lifecycle.verifyPhone, lifecycle.updatePhone, lifecycle.readVerifiedInternalInvocation].every(fn => typeof fn === 'function'))) {
    throw new Error('REPAIR_LIFECYCLE_INVALID_CONFIGURATION');
  }
  if (lifecycle?.cancellationFee !== undefined && (typeof lifecycle.cancellationFee?.read !== 'function'
    || typeof lifecycle.cancellationFee?.close !== 'function')) throw new Error('REPAIR_LIFECYCLE_INVALID_CONFIGURATION');
  if (!repair.collections.applicationRevisions || c.demands !== localTx02SelectionCollections.demands
    || c.applications !== localTx02SelectionCollections.applications || !/^wx[0-9a-f]{16}$/.test(config.expectedWechatAppId)
    || !config.expectedEnvironmentId?.trim() || typeof config.readVerifiedInvocation !== 'function'
    || ![trusted.catalog, trusted.profile, trusted.policy, trusted.createTerms, trusted.readTerms,
      trusted.readContactVersion, trusted.readVerifiedContact, trusted.readObjection].every(fn => typeof fn === 'function')) {
    throw new Error('REPAIR_PUBLIC_INVALID_CONFIGURATION');
  }
  const applicationRevisions = repair.collections.applicationRevisions;
  const storage = createCloudBaseRequestWritePorts(database, c, config.time, config.sha256, repair);
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  const accounts = createCloudBaseSp09AccountAccess<SelectionTransaction>(sp09IdentityCollections);
  const binding = (tx: SelectionTransaction, identity: { appId: string; openId: string }) => accounts.readBinding(tx, identity, true);
  const read = (tx: SelectionTransaction, collection: string, id: string) => readCloudBaseTransactionDocument(tx, collection, id);
  const { readDemandForQuery: _unused, ...selectionRecords } = createLocalCloudBaseSelectionRecords(
    (tx, id) => accounts.readQualification(tx, id, true), repair.collections);
  const sameTransaction = (tx: SelectionTransaction) => async <R>(work: (view: SelectionTransaction) => Promise<R>) => work(tx);

  const common: Omit<RepairPublicGatewayPorts<SelectionTransaction>, 'resolveAccount' | 'write' | 'select' | 'createTerms'> = {
    runAtomic, sha256: config.sha256, nowMilliseconds: config.time.nowMilliseconds,
    readReceipt: storage.readIdempotency, createReceipt: storage.createIdempotency,
    readDemand: storage.readDemand, readRound: (tx, id) => read(tx, repair.collections.rounds, id),
    readRevision: (tx, id) => read(tx, repair.collections.revisions, id),
    readApplication: (tx, id) => read(tx, c.applications, id),
    readApplicationRevision: (tx, id) => read(tx, applicationRevisions, id),
    updateApplication(tx, account, command) {
      if (!storage.repairApplications) throw new Error('REPAIR_VERSIONS_UNAVAILABLE');
      return updateRepairApplication(tx, account, command, {
        ...common, ...accounts.writeControl, applications: storage.repairApplications, policyMatches,
        readQualification: (view, id) => accounts.readQualification(view, id, true),
        createPrivate: storage.createApplicationPrivate,
        readPrivate: (view, id) => read(view, c.applicationPrivate, id),
      });
    },
    readTrade: (tx, id) => read(tx, 'sp08_selection_trades', id),
    catalog: trusted.catalog, profile: trusted.profile, policy: trusted.policy, readTerms: trusted.readTerms,
    readContactVersion: trusted.readContactVersion, readVerifiedContact: trusted.readVerifiedContact,
    readObjection: trusted.readObjection, readGrant: readLocalSelectionGrant,
    readDemandPrivate: (tx, id) => read(tx, c.demandPrivate, id),
  };
  async function update(tx: SelectionTransaction, collection: string, id: string, fields: object) {
    const result: unknown = await tx.collection(collection).doc(id).update(fields);
    if (typeof result !== 'object' || !result || !('updated' in result) || result.updated !== 1 || ('code' in result && result.code)) {
      throw new Error('REPAIR_UPDATE_UNCONFIRMED');
    }
  }
  async function insert(tx: SelectionTransaction, collection: string, id: string, fields: object) {
    if (requireSingleDocumentAddReceipt(await tx.collection(collection).add({ ...fields, _id: id }), 'transaction').documentId !== id) {
      throw new Error('REPAIR_SUPPLEMENT_INSERT_UNCONFIRMED');
    }
  }
  const errandAccountingPorts: ErrandAccountingPorts<SelectionTransaction> | undefined = errandAccounting && {
    ...common, ...accounts.writeControl, runAtomic,
    readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
    readCommission: (tx, id) => read(tx, errandAccounting.commissions, id),
    insertCommission: (tx, id, value) => insert(tx, errandAccounting.commissions, id, value),
    readReview: (tx, id) => read(tx, errandAccounting.reviews, id),
    insertReview: (tx, id, value) => insert(tx, errandAccounting.reviews, id, value),
  };
  const errandCommission = errandAccountingPorts && createErrandCommissionService(errandAccountingPorts);
  const billingMapping = trusted.errandBilling;
  const billingAdmin = trusted.errandBillingAdmin;
  if (billingAdmin && (!billingMapping || typeof billingAdmin.readReviewer !== 'function'
    || typeof billingAdmin.appendAudit !== 'function')) throw Error('BILL_ADMIN_MAPPING_INVALID');
  if (billingAdmin?.web !== undefined && (typeof billingAdmin.web?.readVerifiedSession !== 'function'
    || typeof billingAdmin.web.readAccount !== 'function')) throw Error('BILL_ADMIN_MAPPING_INVALID');
  if (billingMapping) {
    const names = [billingMapping.bills, billingMapping.items, billingMapping.dues, billingMapping.adjustments, billingMapping.credits,
      billingMapping.allocations, billingMapping.cases, billingMapping.caseActions, billingMapping.adminAccess, billingMapping.settlements];
    const used = [...Object.values(c), ...Object.values(repair.collections), ...Object.values(localTx02SelectionCollections),
      ...Object.values(localTx02EffectsCollections), ...Object.values(sp09IdentityCollections),
      ...(errandAccounting ? [errandAccounting.commissions, errandAccounting.reviews] : []),
      ...(errandObjections ? [errandObjections.objections, errandObjections.notes] : []),
      ...(errandRatings ? [errandRatings.ratings, errandRatings.versions, errandRatings.summaries, errandRatings.outbox,
        ...(errandRatings.replies ? [errandRatings.replies.collection] : [])] : []),
      ...(trusted.supplement ? [trusted.supplement.admissions, trusted.supplement.commissions, trusted.supplement.objections,
        trusted.supplement.objectionNotes, trusted.supplement.batch?.checkpoints, trusted.supplement.batch?.parked] : [])];
    if (!errandAccounting || !lifecycle || names.some(name => used.includes(name))) throw Error('BILL_MAPPING_INVALID');
  }
  const billing = billingMapping && errandAccounting ? createLocalErrandBilling({
    mapping: billingMapping, commissions: errandAccounting.commissions, atomic: runAtomic,
    admin: billingAdmin && !trial ? { ...billingAdmin, readReceipt: common.readReceipt, createReceipt: common.createReceipt } : undefined,
    controls: accounts.writeControl, readTrade: common.readTrade, now: config.time.nowMilliseconds, hash: config.sha256,
    readBinding: (tx, id, account) => readErrandTradeBinding({ ...common, readPrivate: (view, key) => read(view, c.applicationPrivate, key) }, tx, id, account, true),
  }) : undefined;
  const supplement: RepairSupplementStore<SelectionTransaction> | undefined = supplementConfig && {
    ordering: batch?.ordering,
    readAdmission: (tx, id) => read(tx, supplementConfig.admissions, id),
    insertAdmission: (tx, id, fields) => insert(tx, supplementConfig.admissions, id, fields),
    updateAdmission: (tx, id, fields) => update(tx, supplementConfig.admissions, id, fields),
    readCommission: (tx, id) => read(tx, supplementConfig.commissions, id),
    insertCommission: (tx, id, fields) => insert(tx, supplementConfig.commissions, id, fields),
    readFeeObjections: (tx, id) => read(tx, supplementConfig.objections, id),
    readObjectionReceipt: (tx, id) => read(tx, supplementConfig.objectionNotes, id + '_objection_note'),
    insertObjectionNote: (tx, id, fields) => insert(tx, supplementConfig.objectionNotes, id, fields),
    writeFeeObjection: (tx, id, fields, exists) => exists ? update(tx, supplementConfig.objections, id, fields)
      : insert(tx, supplementConfig.objections, id, fields),
    updateTrade: (tx, id, fields) => update(tx, 'sp08_selection_trades', id, fields),
    async updateSettlement(tx, id, fields) {
      if (await supplementConfig.updateSettlement(tx, id, fields) !== 1) throw new Error('REPAIR_SETTLEMENT_UPDATE_UNCONFIRMED');
    },
  };
  // Serialize entry to the admission commit and to scanning in this candidate instance.
  // The transaction also writes the trade marker so a separate binding must observe committed admissions.
  const tails = new Map<string, Promise<unknown>>();
  async function ordered<R>(tradeId: string, work: () => Promise<R>): Promise<R> {
    const run = (tails.get(tradeId) ?? Promise.resolve()).then(work, work);
    tails.set(tradeId, run);
    try { return await run; }
    finally { if (tails.get(tradeId) === run) tails.delete(tradeId); }
  }
  function lifecycleService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    if (!lifecycle) throw new Error('REPAIR_LIFECYCLE_UNAVAILABLE');
    const proposal = fee?.proposal;
    const ordinary = proposal?.ordinary;
    return createRepairLifecycle<SelectionTransaction>({ ...common, ...accounts.writeControl, resolveAccount, ...lifecycle,
      errand: { sha256: config.sha256, readApplicationRevision: common.readApplicationRevision,
        readPrivate: (tx, id) => read(tx, c.applicationPrivate, id) },
      async recordErrandTerminal(tx, roundId, tradeId, state) {
        const round = await common.readRound(tx, roundId);
        if (data(round, '_id') !== roundId || data(round, 'state') !== 'selected' || data(round, 'terminalTradeId') !== undefined)
          throw Error('ERRAND_TERMINAL_UNCONFIRMED');
        await update(tx, repair.collections.rounds, roundId, { terminalTradeId: tradeId, terminalState: state });
      },
      updateTrade: (tx, id, fields) => update(tx, 'sp08_selection_trades', id, fields),
      updateGrant: (tx, id, fields) => update(tx, localTx02EffectsCollections.grants, id, fields),
      notify: insertRepairLifecycleNotice,
      ...(errandAccountingPorts ? { recordErrandReviews: (tx: SelectionTransaction, trade: Record<string, unknown>, at: number) =>
        createErrandReviewEligibility(errandAccountingPorts, tx, trade, at) } : {}),
      ...(supplement && fee && proposal && ordinary ? { captureFirstFeeAtEnd: (tx, trade, version) => captureRepairFirstFeeAtEnd({
        ...fee, readFacts: proposal.readFacts, updateScope: ordinary.updateScope, readCommission: supplement.readCommission,
      }, tx, trade, version) } : {}) });
  }
  function errandObjectionService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    if (!errandObjections || !errandAccountingPorts || !lifecycle?.createChange) return null;
    const createChange = lifecycle.createChange;
    return createErrandObjectionService({ ...accounts.writeControl, ...lifecycle, runAtomic, resolveAccount,
      sha256: config.sha256, binding: { ...common, readPrivate: (tx, id) => read(tx, c.applicationPrivate, id) },
      readReceipt: common.readReceipt, createReceipt: common.createReceipt,
      readObjection: (tx, id) => read(tx, errandObjections.objections, id),
      writeObjection: (tx, id, value, exists) => {
        const { _id: _ignored, ...fields } = value;
        return exists ? update(tx, errandObjections.objections, id, fields)
          : insert(tx, errandObjections.objections, id, fields);
      },
      insertNote: (tx, id, value) => insert(tx, errandObjections.notes, id, value),
      readNote: (tx, id) => read(tx, errandObjections.notes, id),
      createChange, updateTrade: (tx, id, value) => update(tx, 'sp08_selection_trades', id, value),
      readReview: errandAccountingPorts.readReview,
      readRatingForEligibility: errandObjections.readRatingForEligibility,
      readCommission: errandAccountingPorts.readCommission,
      updateReview: (tx, id, value) => update(tx, errandAccounting!.reviews, id, value),
      notify: insertErrandObjectionNotice });
  }
  async function expireTrade(tradeId: unknown, context: unknown) {
    if (!lifecycle || typeof tradeId !== 'string' || !tradeId || tradeId.trim() !== tradeId) return { status: 'rejected' };
    let invocation;
    try { invocation = lifecycle.readVerifiedInternalInvocation(context); } catch { return { status: 'rejected' }; }
    const requestId = data(invocation, 'requestId');
    if (data(invocation, 'source') !== 'internal-job' || data(invocation, 'scope') !== 'job.expireTrade' || data(invocation, 'environmentId') !== config.expectedEnvironmentId
      || data(invocation, 'tradeId') !== tradeId || typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) {
      return { status: 'rejected' };
    }
    const expire = () => lifecycleService(async () => null).expire(tradeId, requestId);
    try { return supplement ? await ordered(tradeId, expire) : await expire(); }
    catch { return { status: 'unknown' }; }
  }
  function feeService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    if (!fee) throw new Error('REPAIR_FEE_UNAVAILABLE');
    return createRepairFeeService<SelectionTransaction>({ ...common, ...accounts.writeControl, resolveAccount, ...fee, supplement,
      trial: trial && { ...trial, readQualification: (tx, id) => accounts.readQualification(tx, id, true) },
      mayReadProof: proofService(resolveAccount)?.mayReadProof, readFile: files?.readFile,
      readChange: lifecycle?.readChange, notify: insertRepairFeeNotice });
  }
  async function scanRepairSupplement(tradeId: unknown, context: unknown) {
    if (!supplement || !lifecycle || !supplementId(tradeId) || (trial && trial.tradeId !== tradeId)) return { status: 'rejected' };
    try {
      const job = lifecycle.readVerifiedInternalInvocation(context);
      const requestId = data(job, 'requestId');
      if (data(job, 'source') !== 'internal-job' || data(job, 'scope') !== 'job.formCommission'
        || data(job, 'environmentId') !== config.expectedEnvironmentId || data(job, 'tradeId') !== tradeId
        || !supplementId(requestId) || (trial && !['B1', 'B2', 'B3'].includes(requestId))) return { status: 'rejected' };
      return await ordered(tradeId, () => feeService(async () => null).scan(tradeId));
    } catch { return { status: 'unknown' }; }
  }
  async function formErrandCommission(tradeId: unknown, context: unknown) {
    if (trial || !errandCommission || !lifecycle || !supplementId(tradeId)) return { status: 'rejected' } as const;
    try {
      const job = lifecycle.readVerifiedInternalInvocation(context);
      if (data(job, 'source') !== 'internal-job' || data(job, 'scope') !== 'job.formCommission'
        || data(job, 'environmentId') !== config.expectedEnvironmentId || data(job, 'tradeId') !== tradeId
        || !supplementId(data(job, 'requestId'))) return { status: 'rejected' } as const;
      return await errandCommission.form(tradeId);
    } catch { return { status: 'unknown' } as const; }
  }
  /** Internal business key is account plus month. No public issue command is registered. */
  async function issueErrandBill(accountId: unknown, input: unknown, context: unknown, lookup = false) {
    if (!billing || !lifecycle || trial || !supplementId(accountId) || !supplementRow(input)
      || Object.keys(input).some(k => k !== 'month') || !billingMonth(input.month)) return { status: 'rejected' } as const;
    let job: unknown;
    try { job = lifecycle.readVerifiedInternalInvocation(context); } catch { return { status: 'rejected' } as const; }
    if (data(job, 'source') !== 'internal-job' || data(job, 'scope') !== 'job.issueBill'
      || data(job, 'environmentId') !== config.expectedEnvironmentId || data(job, 'objectId') !== accountId
      || data(job, 'month') !== input.month || !supplementId(data(job, 'requestId'))) return { status: 'rejected' } as const;
    try {
      const value = lookup ? await billing.lookup(accountId, input.month) : await billing.issue(accountId, input.month);
      return value ? { status: 'succeeded', value } as const : { status: 'unknown' } as const;
    } catch { return { status: 'unknown' } as const; }
  }
  async function readErrandBills(input: unknown, context: unknown) {
    if (!billing || !supplementRow(input) || Object.keys(input).some(k => !['protocolVersion','requestId','objectId','operation','payload'].includes(k))
      || input.protocolVersion !== 1 || !supplementId(input.requestId) || !supplementId(input.objectId)
      || (input.operation !== 'list' && input.operation !== 'get') || !supplementRow(input.payload)) return null;
    const { requestId, objectId, operation, payload } = input;
    if (Object.keys(payload).some(k => !(operation === 'list' ? ['month','state','cursor'] : ['cursor']).includes(k))
      || (operation === 'list' && objectId !== 'me') || (payload.month !== undefined && !billingMonth(payload.month))
      || (payload.state !== undefined && !['pending','partial','cleared','zero'].includes(String(payload.state)))
      || (payload.cursor !== undefined && typeof payload.cursor !== 'string')) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
    const actor = accountResolver(context);
    if (!actor) return rejectRepairPublic(requestId, 'unauthenticated', 'ACCESS_DENIED');
    try {
      const account = await runAtomic(actor.resolveAccount);
      if (!account) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
      const scope = JSON.stringify([operation, objectId, payload.month ?? null, payload.state ?? null]);
      let offset = 0;
      if (typeof payload.cursor === 'string') {
        const cursor = billing.codec.decode(account, payload.cursor);
        if (!Array.isArray(cursor) || cursor.length !== 3 || cursor[0] !== 1 || cursor[1] !== scope
          || !Number.isSafeInteger(cursor[2]) || cursor[2] < 1) return rejectRepairPublic(requestId, 'invalid-input', 'CURSOR_INVALID');
        offset = cursor[2] as number;
      }
      if (operation === 'list') {
        const items = await billing.list(account, payload.month as string | undefined, payload.state as string | undefined);
        if (offset > items.length) return rejectRepairPublic(requestId, 'invalid-input', 'CURSOR_INVALID');
        const end = offset + billing.pageSize;
        return { status: 'succeeded', requestId, value: { items: items.slice(offset, end),
          ...(end < items.length ? { nextCursor: billing.codec.encode(account, [1, scope, end]) } : {}) } } as const;
      }
      const detail = await billing.detail(account, objectId);
      if (!detail) return rejectRepairPublic(requestId, 'forbidden', 'BILL_NOT_ISSUED');
      if (offset > detail.items.length) return rejectRepairPublic(requestId, 'invalid-input', 'CURSOR_INVALID');
      const end = offset + billing.pageSize;
      return { status: 'succeeded', requestId, value: { ...detail, items: detail.items.slice(offset, end),
        ...(end < detail.items.length ? { nextCursor: billing.codec.encode(account, [1, scope, end]) } : {}) } } as const;
    } catch { return { status: 'unknown', requestId } as const; }
  }
  const scanBatch = batch && supplement && fee ? createRepairSupplementScan<SelectionTransaction>({
    source: batch.source, atomic: runAtomic, now: config.time.nowMilliseconds, token: randomUUID,
    async read(tx) {
      const row = await read(tx, batch.checkpoints, 'scan');
      if (row === null) return null;
      if (typeof row.checkpoint !== 'string') throw new Error('REPAIR_SCAN_CHECKPOINT_UNCONFIRMED');
      const value: unknown = JSON.parse(row.checkpoint);
      if (!validRepairScanCheckpoint(value)) throw new Error('REPAIR_SCAN_CHECKPOINT_UNCONFIRMED');
      return value;
    },
    async write(tx, checkpoint, exists) {
      const row = { checkpoint: JSON.stringify(checkpoint) };
      if (exists) await update(tx, batch.checkpoints, 'scan', row);
      else await insert(tx, batch.checkpoints, 'scan', row);
      if (!supplementSnapshot(row, await read(tx, batch.checkpoints, 'scan'))) throw new Error('REPAIR_SCAN_CHECKPOINT_UNCONFIRMED');
    },
    async park(tx, parked) {
      const id = parked.item.tradeId;
      const record = { ...parked, retryAt: parked.retryAt ?? null };
      if (await read(tx, batch.parked, id) === null) await insert(tx, batch.parked, id, record);
      else await update(tx, batch.parked, id, record);
      if (!supplementSnapshot(record, await read(tx, batch.parked, id))) throw new Error('REPAIR_SCAN_PARK_UNCONFIRMED');
    },
    async discover(tx, tradeId, at) {
      const trade = await common.readTrade(tx, tradeId);
      if (!supplementRow(trade) || trade._id !== tradeId || !supplementId(trade.objectId)) return null;
      const demand = await common.readDemand(tx, trade.objectId);
      if (!supplementRow(demand) || demand.kind !== 'repair' || await supplement.readCommission(tx, tradeId) !== null) return null;
      return discoverRepairScanItem(trade, await fee.readSettlement(tx, tradeId),
        supplementId(trade.pendingFeeId) ? await fee.readFee(tx, trade.pendingFeeId) : null, at);
    },
    async inspect(tx, item) {
      const { tradeId, pendingId } = item;
      return inspectRepairScanItem(item, await common.readTrade(tx, tradeId), await fee.readSettlement(tx, tradeId),
        await supplement.readCommission(tx, tradeId), pendingId ? await fee.readFee(tx, pendingId) : null, config.time.nowMilliseconds());
    },
    scan: (item, guard) => ordered(item.tradeId, () => feeService(async () => null).scan(item.tradeId, guard)),
  }) : undefined;
  async function scanDue(objectId: unknown, input: unknown, context: unknown) {
    if (trial || !lifecycle || objectId !== 'scan') return { status: 'rejected' } as const;
    let job: unknown;
    try { job = lifecycle.readVerifiedInternalInvocation(context); }
    catch { return { status: 'rejected' } as const; }
    const requestId = data(job, 'requestId');
    const round = data(job, 'roundId');
    const roundSequence = data(job, 'roundSequence');
    const parsed = parseRepairScanInput(input);
    if (data(job, 'source') !== 'internal-job' || data(job, 'scope') !== 'job.scanDue' || data(job, 'objectId') !== 'scan'
      || data(job, 'environmentId') !== config.expectedEnvironmentId || !supplementId(requestId) || !supplementId(round)
      || !supplementTime(roundSequence) || !parsed) {
      return { status: 'rejected' } as const;
    }
    if (data(job, 'kind') === 'errand') {
      if (!trusted.errandScan) return { status: 'rejected' } as const;
      try {
        const at = config.time.nowMilliseconds();
        const page = await runAtomic(tx => trusted.errandScan!(tx, { ...parsed, at }));
        const ids = data(page, 'tradeIds'), cursor = data(page, 'nextCursor');
        if (!Array.isArray(ids) || ids.length > parsed.batchSize || new Set(ids).size !== ids.length
          || !ids.every(supplementId) || (cursor !== undefined && (typeof cursor !== 'string' || !/^[\w-]{1,128}$/.test(cursor) || cursor === parsed.cursor)))
          return { status: 'rejected' } as const;
        let processed = 0, deferred = 0;
        for (const id of ids) {
          const belongs = await runAtomic(async tx => {
            const trade = await common.readTrade(tx, id), objectId = data(trade, 'objectId');
            return typeof objectId === 'string' && data(await common.readDemand(tx, objectId), 'kind') === 'errand';
          });
          if (!belongs) { deferred++; continue; }
          const result = await lifecycleService(async () => null).expire(id, requestId);
          if (result.blocked) deferred++;
          else if (errandCommission && (await errandCommission.form(id)).status !== 'succeeded') deferred++;
          else processed++;
        }
        return { processed, deferred, ...(typeof cursor === 'string' ? { nextCursor: cursor } : {}) };
      } catch { return { processed: 0, deferred: 0, error: 'SCAN_INCOMPLETE' } as const; }
    }
    if (!scanBatch) return { status: 'rejected' } as const;
    return scanBatch(parsed, round, roundSequence, requestId);
  }
  function accountResolver(context: unknown) {
    let identity;
    try { identity = readVerifiedInvocationIdentity(config.readVerifiedInvocation(context), config.expectedWechatAppId, config.expectedEnvironmentId); }
    catch { identity = null; }
    if (!identity) return null;
    const verified = identity;
    const identityPorts = { expectedWechatAppId: config.expectedWechatAppId, readVerifiedWechatIdentity: async () => verified };
    const resolveAccount = async (tx: SelectionTransaction) => {
      const account = await resolveAccountIdentity({ ...identityPorts, findWechatAccountBindings: p => binding(tx, p) });
      return account.kind === 'resolved' ? account.accountId : null;
    };
    return { resolveAccount, identityPorts };
  }
  function proofPorts(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    if (!key || !files || !grants) return null;
    const sign = (message: string) => createHmac('sha256', key).update(message).digest('hex');
    return { ...common, ...accounts.writeControl, resolveAccount, grants,
      files: { readFile: files.readFile, readPrivateFile: createBoundedPrivateFileReader(files.openReadStream),
        digestBytes: (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex') },
      ticketLifetimeMs: 60_000, sign,
      verify: (message: string, signature: string) => timingSafeEqual(Buffer.from(sign(message), 'hex'), Buffer.from(signature, 'hex')) };
  }
  function proofService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    const ports = proofPorts(resolveAccount);
    return ports && fee?.proposal && lifecycle ? createRepairProofAccess({ ...ports, ...fee, proposal: fee.proposal,
      readChange: lifecycle.readChange }) : null;
  }
  function uploadService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    const ports = proofPorts(resolveAccount);
    return ports && upload ? createRepairProofUpload({ ...ports, files: { ...upload, ...ports.files } }) : null;
  }
  async function uploadRepairProof(input: unknown, context: unknown) {
    try {
      const account = accountResolver(context);
      return account ? await uploadService(account.resolveAccount)?.upload(input) ?? false : false;
    } catch { return false; }
  }
  async function checkRepairProof(fileId: unknown, context: unknown) {
    if (!lifecycle || typeof fileId !== 'string' || !fileId || fileId.trim() !== fileId) return false;
    try {
      const job = lifecycle.readVerifiedInternalInvocation(context);
      if (data(job, 'source') !== 'internal-job' || data(job, 'scope') !== 'job.checkMedia'
        || data(job, 'environmentId') !== config.expectedEnvironmentId || data(job, 'fileId') !== fileId) return false;
      return await uploadService(async () => null)?.checkMedia(fileId) ?? false;
    } catch { return false; }
  }
  async function readRepairProof(input: unknown, context: unknown) {
    try {
      const account = accountResolver(context);
      return account ? await proofService(account.resolveAccount)?.read(input) ?? null : null;
    } catch { return null; }
  }
  async function handle(mode: 'submit' | 'query' | 'contact' | 'lifecycle' | 'lifecycleQuery' | 'fee' | 'feeQuery' | 'file', input: unknown, context: unknown) {
    const requestId = data(input, 'requestId');
    if (typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) return null;
    const account = accountResolver(context);
    if (!account) return rejectRepairPublic(requestId, 'unauthenticated', 'ACCESS_DENIED');
    const { resolveAccount, identityPorts } = account;
    const selectionAndTerms: Pick<RepairPublicGatewayPorts<SelectionTransaction>, 'select' | 'createTerms'> = {
      async createTerms(tx, input, confirmedAt) {
        const terms = await trusted.createTerms(tx, input, confirmedAt);
        if (typeof terms !== 'object' || terms === null || !('_id' in terms) || typeof terms._id !== 'string' || !terms._id.trim()) {
          throw new Error('REPAIR_TERMS_UNCONFIRMED');
        }
        await update(tx, 'sp08_selection_trades', input.tradeId, { termsId: terms._id, policyId: input.policyId,
          state: 'active', confirmedAt, dueAt: input.dueAt, contactAccessVersion: 1,
          policyAcknowledgedBy: input.policyAcknowledgedBy, policyAcknowledgedAt: input.policyAcknowledgedAt });
        return terms;
      },
      async select(tx, account, command, authorization) {
        const confirmedAt = config.time.nowMilliseconds();
        const effects = createLocalSelectionEffects(authorization);
        const result = await createCloudBaseRequestSelectionSubmit(config.sha256, { ...effects, ...selectionRecords,
          async insertAuthorization(view, tradeId, trade, selection) {
            if (lifecycle || selection.kind === 'errand') await claimAccountWriteControl(view, trade.applicantAccountId, accounts.writeControl);
            await effects.insertAuthorization(view, tradeId, trade, selection);
          },
          ...identityPorts, ...accounts.writeControl, sha256Utf8Hex: config.sha256, nowMilliseconds: () => confirmedAt,
          runAtomic: sameTransaction(tx), findBindingsForWrite: binding,
          readPublisherQualification: (view, id) => accounts.readQualification(view, id, true) })(command);
        // Selection independently resolves the same verified invocation in the same transaction.
        const demand = await read(tx, c.demands, (command as { objectId: string }).objectId);
        if (!demand || demand.ownerAccountId !== account) throw new Error('REPAIR_ACCOUNT_CHANGED');
        if (errandAccounting && data(result, 'kind') === 'selected' && data(result, 'transactionId')
          && data(await storage.readDemand(tx, (command as { objectId: string }).objectId), 'kind') === 'errand') {
          const tradeId = data(result, 'transactionId');
          if (typeof tradeId !== 'string') throw new Error('ERRAND_SELECTION_UNCONFIRMED');
          const trade = await common.readTrade(tx, tradeId);
          const applicant = data(trade, 'applicantAccountId');
          if (typeof applicant !== 'string') throw new Error('ERRAND_SELECTION_UNCONFIRMED');
          const publisherPerson = verifiedErrandPerson(await errandAccounting.readPerson(tx, account), account);
          const applicantPerson = verifiedErrandPerson(await errandAccounting.readPerson(tx, applicant), applicant);
          if (publisherPerson && applicantPerson && publisherPerson.personId !== applicantPerson.personId) {
            const snapshot = { publisherPersonId: publisherPerson.personId,
              publisherIdentityCheckId: publisherPerson.identityCheckId, applicantPersonId: applicantPerson.personId,
              applicantIdentityCheckId: applicantPerson.identityCheckId };
            await update(tx, 'sp08_selection_trades', tradeId, snapshot);
            const stored = await common.readTrade(tx, tradeId);
            if (!supplementSnapshot(snapshot, stored)) throw new Error('ERRAND_PERSON_SNAPSHOT_UNCONFIRMED');
          }
        }
        return { ...result, confirmedAt };
      },
    };
    const errand = !trial && storage.repairApplications && trusted.readApplicantContext ? createErrandRosterCommands({
      ...common, ...selectionAndTerms, ...accounts.writeControl, resolveAccount,
      applications: storage.repairApplications,
      readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
      createPrivate: storage.createApplicationPrivate,
      readQualification: (tx, id) => accounts.readQualification(tx, id, true),
      applicantContext: trusted.readApplicantContext,
    }) : null;
    async function write(tx: SelectionTransaction, account: string, command: unknown, evidence?:
      Parameters<RepairPublicGatewayPorts<SelectionTransaction>['write']>[3] | ErrandPublicPublication) {
        if (!storage.repairApplications) throw new Error('REPAIR_VERSIONS_UNAVAILABLE');
        const applicationPorts = storage.repairApplications;
        const result = await runNewQualifiedRequestCommand(command, { ...identityPorts, ...accounts.writeControl,
          runAtomic: sameTransaction(tx), findWechatAccountBindingsForWrite: binding,
          readAccountQualificationForWrite: (view, id) => accounts.readQualification(view, id, true) },
        (view, actor, parsed) => {
          if (actor !== account) throw new Error('REPAIR_ACCOUNT_CHANGED');
          const serviceAddress = evidence && 'serviceAddress' in evidence ? evidence.serviceAddress : undefined;
          const applicationEvidence = evidence && 'profileId' in evidence ? evidence : undefined;
          const publication = evidence && 'addresses' in evidence ? evidence : undefined;
          return persistNewRequestCommand(view, actor, parsed, { ...storage,
            createPublicDemand: (t, row) => {
              if (!publication) return storage.createPublicDemand(t, row);
              return storage.createPublicDemand(t, { ...row, communityId: publication.communityId, categoryId: publication.categoryId });
            },
            createDemandPrivate: (t, id, row) => {
              if (!publication) return storage.createDemandPrivate(t, id, row);
              return storage.createDemandPrivate(t, id, { ...row, ...publication.addresses });
            },
            repairApplications: { ...applicationPorts,
            createRevision: (t, id, row) => applicationPorts.createRevision(t, id, { ...row, ...applicationEvidence }) } }, serviceAddress);
        });
        if (result.kind !== 'handled') throw new Error('REPAIR_QUALIFICATION_DENIED');
        return result.result;
    }
    const errandPublic = trusted.errandCatalog ? createErrandPublicEntry<SelectionTransaction>({ ...common,
      ...accounts.writeControl, resolveAccount, catalog: trusted.errandCatalog, write }) : null;
    const gateway = createRepairPublicGateway<SelectionTransaction>({
      ...common, resolveAccount,
      ...selectionAndTerms, write,
    });
    const reopen = !trial && trusted.errandCatalog && lifecycle ? createErrandReopen({
      base: { ...common, ...selectionAndTerms, resolveAccount, write }, ...accounts.writeControl,
      readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
      catalog: trusted.errandCatalog, readQualification: (tx, id) => accounts.readQualification(tx, id, true),
      toEpochMilliseconds: config.time.toEpochMilliseconds,
      async save(tx, input) {
        await update(tx, repair.collections.rounds, input.oldRoundId, { historicalDemandJson: JSON.stringify(input.historicalDemand) });
        await insert(tx, c.demandPrivate, input.newRoundId, input.privateRecord);
        await insert(tx, repair.collections.rounds, input.newRoundId, input.round);
        await update(tx, c.demands, input.demandId, input.demandPatch);
      },
    }) : null;
    try {
      if (reopen && (mode === 'submit' || mode === 'query')) {
        const result = await reopen.execute(input, mode === 'query');
        if (result !== null) return result;
      }
      if (mode === 'submit' && errandPublic) {
        const result = await errandPublic.submit(input);
        if (result !== undefined) return result;
      }
      if (mode === 'query' && errandPublic) {
        const result = await errandPublic.query(input);
        if (result !== undefined) return result;
      }
      if (mode === 'submit' && errand) {
        const result = await errand.submit(input);
        if (result !== undefined) return result;
      }
      if (mode === 'query' && errand) {
        const result = await errand.query(input);
        if (result !== undefined) return result;
      }
      if (mode === 'file') {
        const operation = data(input, 'operation');
        if (operation !== 'getAccess') {
          return await uploadService(resolveAccount)?.execute(input, operation === 'getResult')
            ?? rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
        }
        const value = await proofService(resolveAccount)?.issue(input);
        return value ? { status: 'succeeded', requestId, value } as const
          : rejectRepairPublic(requestId, 'forbidden', 'FILE_ACCESS_DENIED');
      }
      if (mode === 'fee' || mode === 'feeQuery') {
        const operation = data(input, 'operation');
        const original = mode === 'feeQuery' ? parseOperationResultQuery(input)?.payload.originalOperation : undefined;
        const action = original ?? operation;
        const lookup = mode === 'feeQuery';
        const objectId = data(input, 'objectId');
        if (!trial && action === 'raiseObjection') {
          const result = await errandObjectionService(resolveAccount)?.(input, lookup);
          if (result !== undefined) return result;
        }
        if (!fee) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
        if (trial && (action !== 'decide' || objectId !== trial.feeId)) {
          return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
        }
        if (action === 'raiseObjection') {
          if (!supplement || !supplementId(objectId)) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
          const service = createRepairFeeObjection({ ...common, ...accounts.writeControl, resolveAccount, ...fee, store: supplement });
          const result = lookup ? await service(input, true) : await ordered(objectId, async () => {
            const accepted = await service(input, false);
            return accepted?.status === 'admitted' ? service(input, false, 'apply') : accepted;
          });
          return result ?? rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
        }
        if (action === 'withdraw' || action === 'withdrawChange' || action === 'propose' || action === 'proposeChange') {
          const proposal = fee.proposal;
          if (!proposal || !lifecycle) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
          const service = action === 'withdraw' || action === 'withdrawChange' ? createRepairProposalWithdrawal : createLinkedRepairProposal;
          const run = async () => service({ ...common, ...accounts.writeControl, resolveAccount, ...fee, supplement,
            proposal, bindProof: uploadService(resolveAccount)?.bind, readFile: files?.readFile,
            readChange: lifecycle.readChange, notify: insertRepairProposalNotice })(input, lookup);
          return (supplement && !lookup && action === 'propose' && supplementId(objectId) ? await ordered(objectId, run) : await run())
            ?? rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
        }
        const service = feeService(resolveAccount);
        const command = !lookup && supplement ? parseRepairFeeRequest(input) : null;
        if (command?.operation === 'decide') {
          const decision = trial ? trialDecisionSnapshot(trial, command, config.sha256) : input;
          if (!decision || (trial && command.requestId !== requestId)) {
            return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
          }
          const target = await runAtomic(async tx => {
            const accountId = await resolveAccount(tx);
            if (trial && accountId !== trial.applicantId) return null;
            const version = await fee.readFee(tx, command.objectId);
            return accountId && supplementRow(version) && version.approverId === accountId && supplementId(version.tradeId) ? version.tradeId : null;
          });
          if (trial && target !== trial.tradeId) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
          if (target) return await ordered(target, async () => {
            const ended = await runAtomic(async tx => {
              const trade = await common.readTrade(tx, target);
              return supplementRow(trade) && trade.state === 'ended';
            });
            if (!ended && trial) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
            if (!ended) return service.execute(decision, false);
            const accepted = await service.execute(decision, false, true);
            return accepted?.status === 'admitted' ? service.execute(decision, false) : accepted;
          });
        }
        if (trial && !lookup) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
        return await service.execute(input, lookup) ?? rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
      }
      if (mode === 'lifecycle' || mode === 'lifecycleQuery') {
        if (!lifecycle) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
        if (!trial) {
          const result = await errandObjectionService(resolveAccount)?.(input, mode === 'lifecycleQuery');
          if (result !== undefined) return result;
        }
        return await lifecycleService(resolveAccount).execute(input, mode === 'lifecycleQuery')
          ?? rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
      }
      if (mode === 'contact') {
        const query = parseRepairContactQuery(input);
        if (!query) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
        const repairContact = await gateway.contact(query);
        if (repairContact !== undefined) return repairContact;
        const kind = await versionedErrandTrade(query.tradeId, resolveAccount);
        if (kind === 'errand') return await readErrandTradeContact({
          ...common, resolveAccount, lifecycle, readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
        }, query);
        return kind === 'legacy' ? undefined : rejectRepairPublic(requestId, 'forbidden', 'GRANT_EXPIRED');
      }
      const operation = data(input, 'operation');
      const query = mode === 'query' ? parseOperationResultQuery(input) : null;
      const needsRound = mode === 'submit' ? operation === 'submit' || operation === 'selectApplicant'
        : query?.payload.module === 'application' && query.payload.originalOperation === 'submit'
          || query?.payload.module === 'trade' && query.payload.originalOperation === 'selectApplicant';
      if (needsRound) {
        const roundId = data(input, 'objectId');
        if (typeof roundId !== 'string' || !roundId || roundId.trim() !== roundId) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
        const kind = await runAtomic(async tx => {
          const account = await resolveAccountIdentity({ ...identityPorts, findWechatAccountBindings: p => binding(tx, p) });
          if (account.kind !== 'resolved') return null;
          const round = await read(tx, repair.collections.rounds, roundId);
          if (!round || round._id !== roundId || typeof round.demandId !== 'string') return null;
          const demand = await storage.readDemand(tx, round.demandId);
          return typeof demand === 'object' && demand !== null && 'kind' in demand ? demand.kind : null;
        });
        if (kind === 'errand') return { status: 'unknown', requestId } as const;
        if (kind !== 'repair') return { status: 'unknown', requestId } as const;
      }
      if (mode === 'submit' && !parseRepairPublicCommand(input)) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
      return await gateway[mode](input);
    }
    catch (error) {
      if (error instanceof RepairProofRejected) return rejectRepairPublic(requestId, 'business-rejected', 'FILE_NOT_READY');
      if (mode === 'file' && data(input, 'operation') === 'getAccess') return rejectRepairPublic(requestId, 'forbidden', 'FILE_ACCESS_DENIED');
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown', requestId } as const;
      }
      return { status: 'unknown', requestId } as const;
    }
  }
  const cursorCodec = createAccountCursor(config.orders.cursorKey);
  async function versionedErrandTrade(tradeId: string, resolveAccount: (tx: SelectionTransaction) => Promise<string | null>) {
    return runAtomic(async tx => {
      const actor = await resolveAccount(tx);
      if (!actor) return null;
      const trade = await common.readTrade(tx, tradeId);
      const objectId = data(trade, 'objectId');
      if (data(trade, '_id') !== tradeId || typeof objectId !== 'string' || data(trade, 'contactAccessVersion') !== 1
        || (data(trade, 'publisherAccountId') !== actor && data(trade, 'applicantAccountId') !== actor)) {
        if (data(trade, '_id') !== tradeId || typeof objectId !== 'string'
          || (data(trade, 'publisherAccountId') !== actor && data(trade, 'applicantAccountId') !== actor)
          || data(trade, 'contactAccessVersion') !== undefined || data(trade, 'roundId') !== undefined
          || data(trade, 'demandRevisionId') !== undefined) return null;
        return data(await common.readDemand(tx, objectId), 'kind') === 'errand' ? 'legacy' as const : null;
      }
      return data(await common.readDemand(tx, objectId), 'kind') === 'errand' ? 'errand' as const : null;
    });
  }
  async function legacySelectionAllowed(input: unknown, context: unknown) {
    const objectId = data(input, 'objectId');
    const actor = accountResolver(context);
    if (!actor || trial || typeof objectId !== 'string') return false;
    try {
      return await runAtomic(async tx => {
        const account = await actor.resolveAccount(tx);
        const demand = await common.readDemand(tx, objectId);
        return !!account && data(demand, 'kind') === 'repair';
      });
    } catch { return false; }
  }
  async function roster(input: unknown, context: unknown) {
    const requestId = data(input, 'requestId'), roundId = data(input, 'objectId'), payload = data(input, 'payload');
    if (typeof requestId !== 'string' || !requestId || typeof roundId !== 'string' || !roundId || !payload
      || typeof payload !== 'object' || Array.isArray(payload) || data(input, 'protocolVersion') !== 1
      || data(input, 'operation') !== 'list' || Object.keys(input as object).some(k => !['protocolVersion', 'requestId', 'objectId', 'operation', 'payload'].includes(k))
      || Object.keys(payload).some(k => k !== 'cursor')) return null;
    const cursor = data(payload, 'cursor');
    if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 1024)) return rejectRepairPublic(requestId, 'invalid-input', 'CURSOR_INVALID');
    const actor = accountResolver(context);
    const applicantContext = trusted.readApplicantContext;
    if (!actor || trial || !applicantContext) return rejectRepairPublic(requestId, 'forbidden', 'ACCESS_DENIED');
    try {
      return await runAtomic(async tx => {
        const round = await common.readRound(tx, roundId);
        const demandId = data(round, 'demandId');
        const demand = typeof demandId === 'string' ? await common.readDemand(tx, demandId) : null;
        if (data(demand, 'kind') !== 'errand') return undefined;
        const result = await readErrandRoster(tx, { ...common, resolveAccount: actor.resolveAccount,
          cursor: cursorCodec, pageSize: config.orders.pageSize, readPrivate: (view, id) => read(view, c.applicationPrivate, id),
          readRevision: common.readApplicationRevision, applicantContext,
        }, roundId, cursor);
        return result.kind === 'ok' ? { status: 'succeeded', requestId, value: result.value } as const
          : rejectRepairPublic(requestId, 'forbidden', result.kind === 'cursor-invalid' ? 'CURSOR_INVALID' : 'ROUND_ACCESS_DENIED');
      });
    } catch { return { status: 'unknown', requestId } as const; }
  }
  async function orders(input: unknown, context: unknown) {
    const query = parseRepairOrdersQuery(input);
    if (!query) return rejectRepairPublic(String(data(input, 'requestId') ?? ''), 'invalid-input', 'INVALID_FIELD');
    const actor = accountResolver(context);
    if (!actor || trial) return rejectRepairPublic(query.requestId, 'forbidden', 'ACCESS_DENIED');
    try {
      return await readRepairOrders({
        ...common, ...cursorCodec, resolveAccount: actor.resolveAccount,
        pageSize: config.orders.pageSize, scanLimit: config.orders.scanLimit,
        readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
        listIds: (tx, owner, account, offset, limit) => readAccountRowIds(tx,
          owner === 'application' ? c.applications : 'sp08_selection_trades',
          owner === 'publisher' ? 'publisherAccountId' : 'applicantAccountId', account, offset, limit),
      }, query);
    } catch {
      return { status: 'unknown', requestId: query.requestId } as const;
    }
  }
  async function tradeDetail(input: unknown, context: unknown) {
    const query = parseRepairTradeQuery(input);
    if (!query) return rejectRepairPublic(String(data(input, 'requestId') ?? ''), 'invalid-input', 'INVALID_FIELD');
    const actor = accountResolver(context);
    if (!actor || trial) return rejectRepairPublic(query.requestId, 'forbidden', 'TRADE_NOT_VISIBLE');
    try {
      if (await versionedErrandTrade(query.tradeId, actor.resolveAccount) === 'errand') return await readErrandTradeDetail({
        ...common, resolveAccount: actor.resolveAccount, lifecycle, readPrivate: (tx, id) => read(tx, c.applicationPrivate, id),
      }, query);
      if (!lifecycle) return rejectRepairPublic(query.requestId, 'forbidden', 'TRADE_NOT_VISIBLE');
      return await readRepairTradeDetail({ ...common, resolveAccount: actor.resolveAccount, readLifecycle: lifecycle.readLifecycle,
        readChange: lifecycle.readChange, readProtection: trusted.readProtection, fee }, query);
    } catch {
      return { status: 'unknown', requestId: query.requestId } as const;
    }
  }
  async function readWechatSession(context: unknown) {
    const actor = accountResolver(context);
    if (!actor || trial) return null;
    return runAtomic(async tx => {
      const accountId = await actor.resolveAccount(tx);
      return accountId ? { accountId } : null;
    });
  }
  async function readWechatDetail(objectId: string, action: 'detail' | 'candidates', context: unknown) {
    const actor = accountResolver(context);
    const catalogLabels = trusted.catalogLabels;
    if (!actor || trial || !catalogLabels || !trusted.readApplicantContext) return null;
    const readApplicantContext = trusted.readApplicantContext;
    return runAtomic(async tx => {
      const account = await actor.resolveAccount(tx);
      if (!account) return null;
      const round = action === 'candidates' ? await common.readRound(tx, objectId) : null;
      const demandId = action === 'detail' ? objectId : data(round, 'demandId');
      if (typeof demandId !== 'string' || (action === 'candidates' && data(round, '_id') !== objectId)) return null;
      const scope = await readApplicantContext(tx, account);
      if (data(scope, 'accountId') !== account) return null;
      const profileId = data(scope, 'profileId');
      const policyId = data(scope, 'policyId');
      if ((profileId !== undefined && typeof profileId !== 'string') || (policyId !== undefined && typeof policyId !== 'string')) return null;
      const result = await readRepairDetail(tx, {
        ...common, resolveAccount: actor.resolveAccount, catalogLabels,
        readQualification: (view, id) => accounts.readQualification(view, id, true),
        readPrivate: (view, id) => read(view, c.applicationPrivate, id),
      }, demandId, action, profileId, policyId);
      return result && (action === 'detail' || result.roundId === objectId) ? result : null;
    });
  }
  async function readLocalDetail(demandId: string, action: 'detail' | 'candidates', context: unknown,
    profileId?: string, policyId?: string) {
    const actor = accountResolver(context);
    const catalogLabels = trusted.catalogLabels;
    if (!actor || !catalogLabels || (action !== 'detail' && action !== 'candidates')) return null;
    try {
      return await runAtomic(tx => readRepairDetail(tx, {
        ...common, resolveAccount: actor.resolveAccount,
        readQualification: (view, id) => accounts.readQualification(view, id, true),
        readPrivate: (view, id) => read(view, c.applicationPrivate, id),
        catalogLabels,
      }, demandId, action, profileId, policyId));
    } catch { return null; }
  }
  const publication = errandRatings?.publication && errandRatings && !trial ? createErrandRatingPublication({
    ...errandRatings.publication,
    encode: (scope, value) => createAccountCursor(config.orders.cursorKey).encode(scope, value),
    decode: (scope, cursor) => createAccountCursor(config.orders.cursorKey).decode(scope, cursor),
    runAtomic, sha256: config.sha256, now: config.time.nowMilliseconds,
    readRating: (tx, id) => read(tx, errandRatings.ratings, id),
    readVersion: (tx, id) => read(tx, errandRatings.versions, id),
    readSummary: (tx, id) => read(tx, errandRatings.summaries, id),
    updateRating: (tx, id, patch) => update(tx, errandRatings.ratings, id, patch),
    updateVersion: (tx, id, patch) => update(tx, errandRatings.versions, id, patch),
    updateSummary: (tx, id, patch) => update(tx, errandRatings.summaries, id, patch),
    readReceipt: common.readReceipt, createReceipt: common.createReceipt,
    ...(errandRatings.replies ? { readReply: (tx: SelectionTransaction, id: string) => read(tx, errandRatings.replies!.collection, id) } : {}),
  }) : undefined;
  async function reviewErrandRating(input: unknown, context: unknown) {
    const parsed = parseCommandEnvelope(input);
    if (!publication || !parsed.ok || parsed.value.operation !== 'review' || typeof parsed.value.expectedVersion !== 'number'
      || !supplementRow(parsed.value.payload)) return { status: 'invalid' } as const;
    const c = parsed.value, v = c.payload;
    if (!supplementRow(v) || Object.keys(v).some(k => !['type','decision','reason'].includes(k))
      || (v.type !== 'rating' && v.type !== 'reply') || (v.decision !== '通过' && v.decision !== '拒绝') || typeof v.reason !== 'string')
      return { status: 'invalid' } as const;
    if (v.type === 'reply') {
      const service = replyService(async () => null);
      return service ? service.review({ requestId: c.requestId, objectId: c.objectId, operationKey: c.operationKey,
        expectedVersion: Number(c.expectedVersion), decision: v.decision, reason: v.reason }, context) : { status: 'invalid' } as const;
    }
    return publication.review({ requestId: c.requestId, objectId: c.objectId, operationKey: c.operationKey,
      expectedVersion: Number(c.expectedVersion), decision: v.decision, reason: v.reason }, context);
  }
  async function publicErrandRatings(input: unknown, context: unknown) {
    if (!publication || !supplementRow(input) || Object.keys(input).some(k => !['protocolVersion','requestId','objectId','operation','payload'].includes(k))
      || input.protocolVersion !== 1 || input.operation !== 'publicList' || typeof input.requestId !== 'string'
      || !input.requestId || typeof input.objectId !== 'string' || !supplementRow(input.payload)) return null;
    const { requestId, objectId, payload } = input;
    if (Object.keys(payload).some(k => !['kind','role','cursor','sourceVersion'].includes(k)) || payload.kind !== '跑腿'
      || typeof payload.role !== 'string' || (payload.cursor !== undefined && typeof payload.cursor !== 'string')
      || (payload.sourceVersion !== undefined && typeof payload.sourceVersion !== 'number')) return null;
    try {
      const result = await publication.list(objectId, payload.role, context, payload.cursor, payload.sourceVersion);
      if (result.status === 'succeeded') return { status: 'succeeded', requestId, value: result.value };
      const code = result.status === 'version-changed' ? 'SUMMARY_VERSION_CHANGED' : result.status === 'forbidden' ? 'ACCESS_DENIED' : 'INVALID_FIELD';
      return { status: 'rejected', requestId, error: { requestId, code, category: result.status === 'forbidden' ? 'forbidden' : 'invalid-input' } };
    } catch { return { status: 'unknown', requestId }; }
  }
  function ratingPorts(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']): ErrandRatingPorts<SelectionTransaction> | null {
    if (!errandRatings || !errandAccounting || !errandAccountingPorts) return null;
    return { binding: { ...common, readPrivate: (tx, id) => read(tx, c.applicationPrivate, id) },
      ...accounts.writeControl, runAtomic, resolveAccount, readPerson: errandAccounting.readPerson,
      readQualification: (tx, id) => accounts.readQualification(tx, id, true),
      readReview: errandAccountingPorts.readReview, updateReview: (tx, id, patch) => update(tx, errandAccounting.reviews, id, patch),
      readRating: (tx, id) => read(tx, errandRatings.ratings, id), insertRating: (tx, id, value) => insert(tx, errandRatings.ratings, id, value),
      updateRating: (tx, id, patch) => update(tx, errandRatings.ratings, id, patch),
      readForEligibility: errandRatings.readForEligibility,
      readVersion: (tx, id) => read(tx, errandRatings.versions, id), insertVersion: (tx, id, value) => insert(tx, errandRatings.versions, id, value),
      readSummary: (tx, id) => read(tx, errandRatings.summaries, id),
      writeSummary: (tx, id, value, exists) => exists ? update(tx, errandRatings.summaries, id, value) : insert(tx, errandRatings.summaries, id, value),
      readReceipt: common.readReceipt, createReceipt: common.createReceipt,
      notify: (tx, event) => insert(tx, errandRatings.outbox, String(event._id), event),
      verifyImages: errandRatings.verifyImages };
  }
  function replyService(resolveAccount: RepairPublicGatewayPorts<SelectionTransaction>['resolveAccount']) {
    const ports = ratingPorts(resolveAccount);
    const replies = errandRatings?.replies, pub = errandRatings?.publication;
    if (!ports || !replies || !pub || trial) return null;
    return createErrandRatingReply({ ...ports, ...pub,
      readReply: (tx, id) => read(tx, replies.collection, id),
      insertReply: (tx, id, value) => insert(tx, replies.collection, id, value),
      updateReply: (tx, id, value) => update(tx, replies.collection, id, value),
      latestReply: replies.latestReply, mineReviews: replies.mineReviews,
      encode: (scope, value) => createAccountCursor(config.orders.cursorKey).encode(scope, value),
      decode: (scope, cursor) => createAccountCursor(config.orders.cursorKey).decode(scope, cursor) });
  }
  async function rating(input: unknown, context: unknown, mode: 'eligibility' | 'submit' | 'edit' | 'lookup' | 'reply' | 'mine') {
    const actor = accountResolver(context);
    const requestId = data(input, 'requestId');
    if (!actor || trial || !errandRatings || !errandAccounting || !errandAccountingPorts)
      return rejectRepairPublic(typeof requestId === 'string' ? requestId : '', 'forbidden', 'ACCESS_DENIED');
    try {
      if (mode === 'reply' || mode === 'mine' || (mode === 'lookup' && supplementRow(input)
        && supplementRow(input.payload) && input.payload.originalOperation === 'reply')) {
        const service = replyService(actor.resolveAccount);
        return service ? mode === 'mine' ? await service.mine(input) : await service.reply(input, mode === 'lookup') : undefined;
      }
      const ports = ratingPorts(actor.resolveAccount);
      if (!ports) return undefined;
      const service = createErrandRatingService(ports);
      return await service(input, mode) ?? rejectRepairPublic(typeof requestId === 'string' ? requestId : '', 'invalid-input', 'INVALID_FIELD');
    } catch { return { status: 'unknown', requestId: typeof requestId === 'string' ? requestId : '' } as const; }
  }
  return { issueErrandBill, readErrandBills: billing ? readErrandBills : undefined,
    approveErrandCaseCredit: billing?.approveCaseCredit,
    approveWebCaseCredit: billing?.approveWebCaseCredit,
    reviewErrandRating: publication ? reviewErrandRating : undefined, publicErrandRatings: publication ? publicErrandRatings : undefined,
    rating: errandRatings ? (input: unknown, context: unknown, mode: 'eligibility' | 'submit' | 'edit' | 'lookup' | 'reply' | 'mine') => rating(input, context, mode) : undefined,
    readLocalDetail, readWechatSession, readWechatDetail, tradeDetail, orders, roster, legacySelectionAllowed, submit: (input: unknown, context: unknown) => handle('submit', input, context),
    file: (input: unknown, context: unknown) => handle('file', input, context), readRepairProof, uploadRepairProof, checkRepairProof,
    query: (input: unknown, context: unknown) => handle('query', input, context),
    contact: (input: unknown, context: unknown) => handle('contact', input, context),
    lifecycle: (input: unknown, context: unknown) => handle('lifecycle', input, context),
    lifecycleQuery: (input: unknown, context: unknown) => handle('lifecycleQuery', input, context),
    fee: fee ? (input: unknown, context: unknown) => handle('fee', input, context) : undefined,
    feeQuery: fee ? (input: unknown, context: unknown) => handle('feeQuery', input, context) : undefined,
    objection: supplement || errandObjections ? (input: unknown, context: unknown) => handle('fee', input, context) : undefined,
    objectionQuery: supplement || errandObjections ? (input: unknown, context: unknown) => handle('feeQuery', input, context) : undefined,
    expireTrade, scanRepairSupplement, scanDue, formErrandCommission };
}
function data(input: unknown, key: string): unknown {
  try {
    if (typeof input !== 'object' || input === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch { return undefined; }
}
