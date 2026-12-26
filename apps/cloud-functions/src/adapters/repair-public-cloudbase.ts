import { createRepairPublicGateway, rejectRepairPublic, type RepairPublicGatewayPorts } from '../../../../packages/shared/src/application/repair-public-gateway';
import { parseRepairPublicCommand, parseRepairContactQuery } from '../../../../packages/shared/src/contracts/repair-public-command';
import { parseOperationResultQuery } from '../../../../packages/shared/src/contracts/operation-result-query';
import { resolveAccountIdentity } from '../../../../packages/shared/src/application/resolve-account-identity';
import { runNewQualifiedRequestCommand } from '../../../../packages/shared/src/application/run-new-qualified-request-command';
import { persistNewRequestCommand } from '../../../../packages/shared/src/application/request-write-service';
import { createCloudBaseRequestWritePorts } from './request-writes-cloudbase';
import { createCloudBaseRequestSelectionSubmit, type SelectionTransaction } from './request-selection-cloudbase-submit';
import { createLocalCloudBaseSelectionRecords, localTx02SelectionCollections } from './request-selection-cloudbase-records';
import { createLocalSelectionEffects, readLocalSelectionGrant } from './request-selection-cloudbase-effects';
import { createCloudBaseSp09AccountAccess, sp09IdentityCollections } from './identity-withdrawal-cloudbase';
import { createCloudBasePrivateAddressBookTransactionRunner, CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';
import { readCloudBaseTransactionDocument } from './private-address-book-cloudbase-transaction-document-reader';
import { readVerifiedInvocationIdentity } from '../entrypoints/verified-invocation-identity';

type WriteArguments = Parameters<typeof createCloudBaseRequestWritePorts<SelectionTransaction>>;
export type RepairPublicTrustedPorts = Pick<RepairPublicGatewayPorts<SelectionTransaction>,
  'catalog' | 'profile' | 'policy' | 'createTerms' | 'readTerms' | 'readContactVersion' | 'readVerifiedContact' | 'readObjection'>;
export interface RepairPublicConfiguration {
  readonly collections: WriteArguments[1]; readonly time: WriteArguments[2]; readonly sha256: WriteArguments[3];
  readonly repair: NonNullable<WriteArguments[4]>; readonly trusted: RepairPublicTrustedPorts;
  readonly expectedWechatAppId: string; readonly expectedEnvironmentId: string;
  readonly readVerifiedInvocation: (context: unknown) => unknown;
}

/** Local candidate composition. Platform trust and terms storage must be supplied explicitly. */
export function createCloudBaseRepairPublicGateway(database: CloudBaseF09TransactionDatabase<SelectionTransaction>, config: RepairPublicConfiguration) {
  const { collections: c, repair, trusted } = config;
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

  async function handle(mode: 'submit' | 'query' | 'contact', input: unknown, context: unknown) {
    const requestId = data(input, 'requestId');
    if (typeof requestId !== 'string' || !requestId || requestId.trim() !== requestId) return null;
    let identity;
    try { identity = readVerifiedInvocationIdentity(config.readVerifiedInvocation(context), config.expectedWechatAppId, config.expectedEnvironmentId); }
    catch { identity = null; }
    if (!identity) return rejectRepairPublic(requestId, 'unauthenticated', 'ACCESS_DENIED');
    const verified = identity;
    const identityPorts = { expectedWechatAppId: config.expectedWechatAppId, readVerifiedWechatIdentity: async () => verified };
    const gateway = createRepairPublicGateway<SelectionTransaction>({
      runAtomic, sha256: config.sha256, nowMilliseconds: config.time.nowMilliseconds,
      async resolveAccount(tx) {
        const account = await resolveAccountIdentity({ ...identityPorts, findWechatAccountBindings: p => binding(tx, p) });
        return account.kind === 'resolved' ? account.accountId : null;
      },
      readReceipt: storage.readIdempotency, createReceipt: storage.createIdempotency,
      readDemand: storage.readDemand, readRound: (tx, id) => read(tx, repair.collections.rounds, id),
      readRevision: (tx, id) => read(tx, repair.collections.revisions, id),
      readApplication: (tx, id) => read(tx, c.applications, id),
      readApplicationRevision: (tx, id) => read(tx, applicationRevisions, id),
      readTrade: (tx, id) => read(tx, 'sp08_selection_trades', id),
      catalog: trusted.catalog, profile: trusted.profile, policy: trusted.policy, readTerms: trusted.readTerms,
      readContactVersion: trusted.readContactVersion, readVerifiedContact: trusted.readVerifiedContact,
      readObjection: trusted.readObjection, readGrant: readLocalSelectionGrant,
      readDemandPrivate: (tx, id) => read(tx, c.demandPrivate, id),
      async createTerms(tx, input, confirmedAt) {
        const terms = await trusted.createTerms(tx, input, confirmedAt);
        if (typeof terms !== 'object' || terms === null || !('_id' in terms) || typeof terms._id !== 'string' || !terms._id.trim()) {
          throw new Error('REPAIR_TERMS_UNCONFIRMED');
        }
        const update: unknown = await tx.collection('sp08_selection_trades').doc(input.tradeId).update({ termsId: terms._id, policyId: input.policyId,
          state: 'active', confirmedAt, dueAt: input.dueAt, contactAccessVersion: 1,
          policyAcknowledgedBy: input.policyAcknowledgedBy, policyAcknowledgedAt: input.policyAcknowledgedAt });
        if (typeof update !== 'object' || update === null || !('updated' in update) || update.updated !== 1
          || ('code' in update && update.code)) throw new Error('REPAIR_TRADE_TERMS_UNCONFIRMED');
        return terms;
      },
      async write(tx, account, command, evidence) {
        if (!storage.repairApplications) throw new Error('REPAIR_VERSIONS_UNAVAILABLE');
        const applicationPorts = storage.repairApplications;
        const result = await runNewQualifiedRequestCommand(command, { ...identityPorts, ...accounts.writeControl,
          runAtomic: sameTransaction(tx), findWechatAccountBindingsForWrite: binding,
          readAccountQualificationForWrite: (view, id) => accounts.readQualification(view, id, true) },
        (view, actor, parsed) => {
          if (actor !== account) throw new Error('REPAIR_ACCOUNT_CHANGED');
          const serviceAddress = evidence && 'serviceAddress' in evidence ? evidence.serviceAddress : undefined;
          const applicationEvidence = evidence && 'profileId' in evidence ? evidence : undefined;
          return persistNewRequestCommand(view, actor, parsed, { ...storage, repairApplications: { ...applicationPorts,
            createRevision: (t, id, row) => applicationPorts.createRevision(t, id, { ...row, ...applicationEvidence }) } }, serviceAddress);
        });
        if (result.kind !== 'handled') throw new Error('REPAIR_QUALIFICATION_DENIED');
        return result.result;
      },
      async select(tx, account, command, authorization) {
        const confirmedAt = config.time.nowMilliseconds();
        const result = await createCloudBaseRequestSelectionSubmit(config.sha256, { ...createLocalSelectionEffects(authorization), ...selectionRecords,
          ...identityPorts, ...accounts.writeControl, sha256Utf8Hex: config.sha256, nowMilliseconds: () => confirmedAt,
          runAtomic: sameTransaction(tx), findBindingsForWrite: binding,
          readPublisherQualification: (view, id) => accounts.readQualification(view, id, true) })(command);
        // Selection independently resolves the same verified invocation in the same transaction.
        const demand = await read(tx, c.demands, (command as { objectId: string }).objectId);
        if (!demand || demand.ownerAccountId !== account) throw new Error('REPAIR_ACCOUNT_CHANGED');
        return { ...result, confirmedAt };
      },
    });
    try {
      if (mode === 'contact') {
        const query = parseRepairContactQuery(input);
        return query ? await gateway.contact(query) : rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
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
        if (kind === 'errand') return undefined;
        if (kind !== 'repair') return { status: 'unknown', requestId } as const;
      }
      if (mode === 'submit' && !parseRepairPublicCommand(input)) return rejectRepairPublic(requestId, 'invalid-input', 'INVALID_FIELD');
      return await gateway[mode](input);
    }
    catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN) {
        return { status: 'unknown', requestId } as const;
      }
      return { status: 'unknown', requestId } as const;
    }
  }
  return { submit: (input: unknown, context: unknown) => handle('submit', input, context),
    query: (input: unknown, context: unknown) => handle('query', input, context),
    contact: (input: unknown, context: unknown) => handle('contact', input, context) };
}
function data(input: unknown, key: string): unknown {
  try {
    if (typeof input !== 'object' || input === null) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch { return undefined; }
}
