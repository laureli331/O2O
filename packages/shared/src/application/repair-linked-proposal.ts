import { parseLinkedRepairProposal } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { hasVerifiedRepairTermsRevision } from './repair-trade-contact';
import type { RepairFeePorts } from './repair-fee';

type Proposal = NonNullable<ReturnType<typeof parseLinkedRepairProposal>>;
type Row = Record<string, unknown>;
export interface LinkedProposalPorts<T> {
  /** Complete current scope, including the single pending fee and eligible unlinked content proposal. */
  readonly readFacts: (tx: T, tradeId: string) => Promise<unknown>;
  readonly bind: (tx: T, binding: { proposal: Proposal; actor: string; reviewer: string; at: number; baseTermsId: string;
    previousVersion: number; changeId: string; feeId: string; stageId: string }) => Promise<unknown>;
}
interface Ports<T> extends AccountWriteControlStore<T>, Pick<RepairFeePorts<T>, 'readStage' | 'readFee' | 'readDecisionFacts'> {
  readonly proposal: LinkedProposalPorts<T>;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readTerms: (tx: T, id: string) => Promise<unknown>;
  readonly readChange: (tx: T, id: string) => Promise<unknown>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly nowMilliseconds: () => number;
  readonly sha256: IdempotencySha256Utf8Hex;
}
function row(value: unknown): value is Row { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function pending(value: unknown, key: string, tradeId: string, actor: string, reviewer: string, now: number): value is Row & { version: number } {
  return row(value) && value._id === key && value.tradeId === tradeId && value.state === 'pending' && positive(value.version)
    && value.authorId === actor && (value.kind === 'content' ? value.reviewerId : value.approverId) === reviewer
    && (value.expiresAt === undefined || (positive(value.expiresAt) && value.expiresAt > now));
}

export function createLinkedRepairProposal<T>(p: Ports<T>) {
  return async (input: unknown, lookup: boolean) => {
    const query = lookup ? parseOperationResultQuery(input) : null;
    const proposal = lookup ? null : parseLinkedRepairProposal(input);
    const envelope = query ?? proposal;
    if (!envelope) return null;
    const { requestId, objectId: tradeId } = envelope;
    const operation = proposal?.operation ?? (query?.payload.module + '.' + query?.payload.originalOperation);
    const key = proposal?.operationKey ?? query?.payload.originalOperationKey;
    if (!key || (operation !== 'trade.proposeChange' && operation !== 'fee.propose')) return null;
    const reject = (code: string) => ({ status: 'rejected', requestId, error: { requestId, category: 'business-rejected', code } } as const);
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      const trade = await p.readTrade(tx, tradeId);
      if (!actor || !row(trade) || trade._id !== tradeId || trade.contactAccessVersion !== 1 || !id(trade.termsId)
        || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
        || (trade.publisherAccountId !== actor && trade.applicantAccountId !== actor)) return reject('ACCESS_DENIED');
      const reviewer = trade.publisherAccountId === actor ? trade.applicantAccountId : trade.publisherAccountId;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, tradeId]), operation: 'public.' + operation, operationKey: key }, p.sha256);
      if (!claim.ok) throw new Error('PROPOSAL_INVALID_KEY');
      const digest = proposal && p.sha256(JSON.stringify({ ...proposal, requestId: undefined }));
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.accountId !== actor || prior.objectId !== tradeId
          || prior.operation !== operation || !id(prior.requestId) || !id(prior.changeId) || !id(prior.feeId)
          || !positive(prior.changeVersion) || !positive(prior.feeVersion) || !positive(prior.tradeVersion)
          || !positive(trade.version) || trade.version < prior.tradeVersion || !id(prior.stageId)
          || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest)) return reject('RESULT_NOT_VISIBLE');
        if (proposal && digest !== prior.digest) return reject('OPERATION_KEY_CONFLICT');
        const change = await p.readChange(tx, prior.changeId);
        const fee = await p.readFee(tx, prior.feeId);
        if (!row(change) || !row(fee) || change._id !== prior.changeId || fee._id !== prior.feeId
          || change.authorId !== actor || fee.authorId !== actor || change.tradeId !== tradeId || fee.tradeId !== tradeId
          || change.reviewerId !== reviewer || fee.approverId !== reviewer || change.feeVersionId !== prior.feeId
          || fee.linkedChangeId !== prior.changeId || fee.stageId !== prior.stageId
          || !positive(change.version) || change.version < prior.changeVersion || !positive(fee.version) || fee.version < prior.feeVersion
          || !isCnyFen(prior.serviceFen) || !isCnyFen(prior.expenseFen)) return reject('RESULT_NOT_VISIBLE');
        const value = operation === 'trade.proposeChange' ? { changeId: prior.changeId, version: prior.changeVersion, state: '待确认' }
          : { stageId: prior.stageId, feeVersionId: prior.feeId, version: prior.feeVersion, serviceFen: prior.serviceFen, expenseFen: prior.expenseFen };
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return proposal ? original : { status: 'succeeded', requestId, value: { original } } as const;
      }
      if (!proposal) return { status: 'unknown', requestId } as const;
      const now = p.nowMilliseconds();
      if (!digest || !/^[a-f0-9]{64}$/.test(digest) || trade.state !== 'active' || trade.version !== proposal.expectedVersion
        || !positive(now) || !positive(trade.dueAt) || now > trade.dueAt || !positive(trade.confirmedAt) || now < trade.confirmedAt
        || !id(trade.objectId) || !positive(trade.round)) return reject('TERMS_STALE');
      const terms = await p.readTerms(tx, trade.termsId);
      const facts = await p.proposal.readFacts(tx, tradeId);
      if (!row(terms) || terms._id !== trade.termsId || terms.tradeId !== tradeId || terms.demandId !== trade.objectId
        || terms.demandRevisionId !== trade.demandRevisionId || terms.dueAt !== trade.dueAt || terms.policyId !== trade.policyId
        || !await hasVerifiedRepairTermsRevision(tx, trade, terms, p.readTerms)
        || !row(facts) || facts.complete !== true || facts.allowed !== true || facts.kind !== 'ordinary'
        || facts.tradeId !== tradeId || facts.tradeVersion !== trade.version || facts.termsId !== trade.termsId
        || facts.actor !== actor || facts.reviewer !== reviewer || !positive(facts.counterpartVersion)
        || facts.counterpartVersion >= Number.MAX_SAFE_INTEGER || !isCnyFen(facts.otherStagesFen)) return reject('PROPOSAL_FACTS_UNCONFIRMED');
      const isChange = proposal.operation === 'trade.proposeChange';
      const feeId = isChange ? proposal.linkedFeeVersionId : claim.documentId + '_fee';
      const changeId = isChange ? claim.documentId + '_change' : proposal.linkedChangeId;
      const opposite = isChange ? await p.readFee(tx, feeId) : await p.readChange(tx, changeId);
      if (!pending(opposite, isChange ? feeId : changeId, tradeId, actor, reviewer, now)
        || opposite.version !== facts.counterpartVersion || opposite.linkedChangeId != null || opposite.feeVersionId != null
        || (isChange && opposite.kind === 'content')
        || (isChange ? proposal.baseTermsId !== trade.termsId || trade.pendingFeeId !== feeId || facts.pendingFeeId !== feeId || facts.pendingChangeId != null
          : opposite.kind !== 'content' || opposite.baseTermsId !== trade.termsId || trade.pendingFeeId != null
            || facts.pendingFeeId != null || facts.pendingChangeId !== changeId)) return reject('PROPOSAL_STALE');
      const stageId = isChange ? opposite.stageId : proposal.stageId ?? claim.documentId + '_stage';
      const serviceFen = isChange ? opposite.serviceFen : proposal.serviceFen;
      const expenseFen = isChange ? opposite.expenseFen : proposal.expenseFen;
      const content = isChange ? proposal.content : row(opposite.proposal) && Object.keys(opposite.proposal).length === 1 ? opposite.proposal.content : null;
      if (!id(stageId) || !id(content) || !isCnyFen(serviceFen) || !isCnyFen(expenseFen)
        || !isCnyFen(facts.otherStagesFen + serviceFen + expenseFen)) return reject('PROPOSAL_STALE');
      const stage = await p.readStage(tx, stageId);
      if (isChange || proposal.stageId) {
        if (!row(stage) || stage._id !== stageId || stage.tradeId !== tradeId
          || (!isChange && (stage.activeVersionId ?? null) !== (proposal.baseFeeVersionId ?? null))) return reject('PROPOSAL_STALE');
      } else if (stage !== null) return reject('PROPOSAL_STALE');
      await claimAccountWriteControl(tx, actor, p);
      await claimAccountWriteControl(tx, reviewer, p);
      if (await p.proposal.bind(tx, { proposal, actor, reviewer, at: now, baseTermsId: trade.termsId,
        previousVersion: opposite.version, changeId, feeId, stageId }) !== 1) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      const updated = await p.readTrade(tx, tradeId);
      const change = await p.readChange(tx, changeId);
      const fee = await p.readFee(tx, feeId);
      const updatedStage = await p.readStage(tx, stageId);
      const decision = await p.readDecisionFacts(tx, tradeId, feeId);
      const changeVersion = isChange ? 1 : opposite.version + 1;
      const feeVersion = isChange ? opposite.version + 1 : 1;
      if (!row(updated) || updated._id !== tradeId || updated.version !== trade.version + 1 || updated.pendingFeeId !== feeId
        || updated.termsId !== trade.termsId || updated.dueAt !== trade.dueAt || updated.state !== trade.state
        || updated.publisherAccountId !== trade.publisherAccountId || updated.applicantAccountId !== trade.applicantAccountId
        || !pending(change, changeId, tradeId, actor, reviewer, now) || change.version !== changeVersion || change.kind !== 'content'
        || change.baseTermsId !== trade.termsId || change.feeVersionId !== feeId || change.expectedFeeVersion !== feeVersion
        || !row(change.proposal) || change.proposal.content !== content || Object.keys(change.proposal).length !== 1
        || !pending(fee, feeId, tradeId, actor, reviewer, now) || fee.version !== feeVersion || fee.linkedChangeId !== changeId
        || fee.stageId !== stageId || fee.serviceFen !== serviceFen || fee.expenseFen !== expenseFen
        || (isChange ? fee.expiresAt !== opposite.expiresAt || fee.name !== opposite.name || fee.willingToAdvance !== opposite.willingToAdvance
          || fee.advanceLimitFen !== opposite.advanceLimitFen || JSON.stringify(fee.items) !== JSON.stringify(opposite.items)
          : change.receivedAt !== opposite.receivedAt || change.expiresAt !== opposite.expiresAt || fee.name !== proposal.name
            || fee.willingToAdvance !== proposal.willingToAdvance || fee.advanceLimitFen !== proposal.advanceLimitFen
            || JSON.stringify(fee.items) !== JSON.stringify(proposal.items))
        || !row(updatedStage) || updatedStage._id !== stageId || updatedStage.tradeId !== tradeId
        || updatedStage.activeVersionId !== (row(stage) ? stage.activeVersionId : undefined)
        || !row(decision) || decision.tradeId !== tradeId || decision.tradeVersion !== updated.version || decision.termsId !== trade.termsId
        || decision.kind !== 'linked-content' || decision.complete !== true || decision.feeId !== feeId || decision.feeVersion !== feeVersion
        || decision.linkedChangeId !== changeId || decision.linkedChangeVersion !== changeVersion) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      await p.createReceipt(tx, claim.documentId, { _id: claim.documentId, operation, accountId: actor, objectId: tradeId,
        requestId, digest, tradeVersion: updated.version, changeId, changeVersion, feeId, feeVersion, stageId, serviceFen, expenseFen });
      const value = isChange ? { changeId, version: changeVersion, state: '待确认' }
        : { stageId, feeVersionId: feeId, version: feeVersion, serviceFen, expenseFen };
      return { status: 'succeeded', requestId, value } as const;
    });
  };
}
