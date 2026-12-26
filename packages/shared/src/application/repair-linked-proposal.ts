import { parseLinkedRepairProposal, parseRepairProposalWithdrawal } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { hasVerifiedRepairTermsRevision } from './repair-trade-contact';
import type { RepairFeePorts } from './repair-fee';

type Proposal = NonNullable<ReturnType<typeof parseLinkedRepairProposal>>;
type Withdrawal = NonNullable<ReturnType<typeof parseRepairProposalWithdrawal>>;
type Row = Record<string, unknown>;
export interface LinkedProposalPorts<T> {
  /** Complete current scope. For an empty scope both pending IDs and counterpartVersion must be null. */
  readonly readFacts: (tx: T, tradeId: string) => Promise<unknown>;
  /** Insert only the first proposal, advance the matching trade version and update the pending scope atomically. */
  readonly createFirst?: (tx: T, input: { proposal: Proposal; actor: string; reviewer: string; at: number;
    proposalId: string }) => Promise<unknown>;
  /** Only with withdrawalSafe facts confirming no other pending linkage, proof or proof grant.
   * Compare both versions, close the proposal and clear its pending scope in this transaction. */
  readonly withdrawFirst?: (tx: T, input: { operation: Withdrawal['operation']; proposalId: string; proposalVersion: number;
    tradeId: string; tradeVersion: number; actor: string; at: number }) => Promise<unknown>;
  readonly bind: (tx: T, binding: { proposal: Proposal; actor: string; reviewer: string; at: number; baseTermsId: string;
    previousVersion: number; changeId: string; feeId: string; stageId: string }) => Promise<unknown>;
}
export interface RepairProposalNotice {
  readonly operation: Proposal['operation'] | Withdrawal['operation'];
  readonly tradeId: string;
  readonly objectId: string;
  readonly round: number;
  readonly receiptId: string;
  readonly proposalId: string;
  readonly version: number;
  readonly recipientId: string;
  readonly requestId: string;
  readonly at: number;
}
interface Ports<T> extends AccountWriteControlStore<T>, Pick<RepairFeePorts<T>, 'readStage' | 'readFee' | 'readDecisionFacts' | 'readSettlement'> {
  readonly proposal: LinkedProposalPorts<T>;
  readonly notify: (tx: T, source: RepairProposalNotice) => Promise<void>;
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

function currentScope(facts: unknown, trade: Row, actor: string, reviewer: string): facts is Row & { otherStagesFen: number } {
  return row(facts) && facts.complete === true && facts.allowed === true && facts.kind === 'ordinary'
    && facts.tradeId === trade._id && facts.tradeVersion === trade.version && facts.termsId === trade.termsId
    && facts.actor === actor && facts.reviewer === reviewer && isCnyFen(facts.otherStagesFen);
}

function matchesFee(fee: Row, proposal: Extract<Proposal, { operation: 'fee.propose' }>) {
  return fee.serviceFen === proposal.serviceFen && fee.expenseFen === proposal.expenseFen
    && fee.name === proposal.name && fee.willingToAdvance === proposal.willingToAdvance
    && fee.advanceLimitFen === proposal.advanceLimitFen && JSON.stringify(fee.items) === JSON.stringify(proposal.items);
}

function matchesChange(change: Row, baseTermsId: string, content: string) {
  return change.kind === 'content' && change.baseTermsId === baseTermsId && row(change.proposal)
    && change.proposal.content === content && Object.keys(change.proposal).length === 1;
}

async function validStage<T>(p: Ports<T>, tx: T, stage: Row, stageId: string, tradeId: string) {
  if (stage._id !== stageId || stage.tradeId !== tradeId) return false;
  if (stage.activeVersionId == null) return true;
  if (!id(stage.activeVersionId)) return false;
  const active = await p.readFee(tx, stage.activeVersionId);
  return row(active) && active._id === stage.activeVersionId && active.stageId === stageId && active.tradeId === tradeId
    && active.state === 'effective' && positive(active.version);
}

async function recordProposal<T>(p: Ports<T>, tx: T, proposal: Proposal, trade: Row, actor: string, reviewer: string,
  at: number, receiptId: string, digest: string, proposalId: string, version: number, result: object) {
  if (!id(trade.objectId) || !positive(trade.round)) throw new Error('PROPOSAL_NOTICE_SOURCE_INVALID');
  const { operation, requestId, objectId: tradeId } = proposal;
  await p.createReceipt(tx, receiptId, { _id: receiptId, accountId: actor, objectId: tradeId, operation, requestId,
    digest, tradeVersion: proposal.expectedVersion + 1, proposedAt: at, ...result });
  await p.notify(tx, { tradeId, objectId: trade.objectId, round: trade.round, receiptId, proposalId, version,
    operation, requestId, recipientId: reviewer, at });
}

async function createFirst<T>(p: Ports<T>, tx: T, proposal: Proposal, trade: Row, terms: Row, facts: Row & { otherStagesFen: number },
  actor: string, reviewer: string, now: number, receiptId: string, digest: string) {
  const tradeId = proposal.objectId;
  const isChange = proposal.operation === 'trade.proposeChange';
  const proposalId = receiptId + (isChange ? '_change' : '_fee');
  if (!p.proposal.createFirst || facts.counterpartVersion !== null || facts.pendingFeeId !== null || facts.pendingChangeId !== null
    || trade.pendingFeeId != null || (isChange ? proposal.baseTermsId !== trade.termsId
      : !isCnyFen(facts.otherStagesFen + proposal.serviceFen + proposal.expenseFen))) return null;
  const stageId = isChange ? null : proposal.stageId;
  const stage = stageId ? await p.readStage(tx, stageId) : null;
  if (!isChange && (!id(stageId) || !row(stage) || !await validStage(p, tx, stage, stageId, tradeId)
    || (stage.activeVersionId ?? null) !== (proposal.baseFeeVersionId ?? null))) return null;
  await claimAccountWriteControl(tx, actor, p);
  await claimAccountWriteControl(tx, reviewer, p);
  if (await p.proposal.createFirst(tx, { proposal, actor, reviewer, at: now, proposalId }) !== 1) {
    throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
  }
  const updated = await p.readTrade(tx, tradeId);
  const nextFacts = await p.proposal.readFacts(tx, tradeId);
  const created = isChange ? await p.readChange(tx, proposalId) : await p.readFee(tx, proposalId);
  const nextStage = stageId ? await p.readStage(tx, stageId) : null;
  const version = proposal.expectedVersion + 1;
  if (!row(updated) || updated._id !== tradeId || updated.version !== version || updated.termsId !== trade.termsId
    || updated.state !== trade.state || updated.dueAt !== trade.dueAt || updated.publisherAccountId !== trade.publisherAccountId
    || updated.objectId !== trade.objectId || updated.round !== trade.round || updated.policyId !== trade.policyId
    || updated.demandRevisionId !== trade.demandRevisionId || updated.contactAccessVersion !== trade.contactAccessVersion
    || updated.initialTermsId !== trade.initialTermsId || updated.confirmedAt !== trade.confirmedAt
    || updated.applicantAccountId !== trade.applicantAccountId || (updated.pendingFeeId ?? null) !== (isChange ? null : proposalId)
    || !currentScope(nextFacts, updated, actor, reviewer) || nextFacts.otherStagesFen !== facts.otherStagesFen
    || nextFacts.counterpartVersion !== 1 || nextFacts.pendingFeeId !== (isChange ? null : proposalId)
    || nextFacts.pendingChangeId !== (isChange ? proposalId : null)
    || !pending(created, proposalId, tradeId, actor, reviewer, now) || created.version !== 1
    || created.linkedChangeId != null || created.feeVersionId != null || created.expectedFeeVersion != null
    || (isChange ? !matchesChange(created, proposal.baseTermsId, proposal.content) || created.receivedAt !== now
      : created.kind === 'content' || created.stageId !== stageId || !matchesFee(created, proposal) || !row(nextStage) || !row(stage)
        || nextStage._id !== stage._id || nextStage.tradeId !== tradeId || nextStage.activeVersionId !== stage.activeVersionId)
    || !id(terms._id) || JSON.stringify(await p.readTerms(tx, terms._id)) !== JSON.stringify(terms)) {
    throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
  }
  const value = isChange ? { changeId: proposalId, version: 1, state: '待确认' }
    : { stageId: proposal.stageId, feeVersionId: proposalId, version: 1, serviceFen: proposal.serviceFen, expenseFen: proposal.expenseFen };
  await recordProposal(p, tx, proposal, trade, actor, reviewer, now, receiptId, digest, proposalId, value.version,
    { standalone: true, ...value });
  return value;
}

function recoverFirst(prior: Row, current: unknown, actor: string, reviewer: string) {
  const isChange = prior.operation === 'trade.proposeChange';
  const proposalId = isChange ? prior.changeId : prior.feeVersionId;
  if (prior.version !== 1 || !id(proposalId) || proposalId !== prior._id + (isChange ? '_change' : '_fee')) return null;
  if (!row(current) || current._id !== proposalId || current.tradeId !== prior.objectId || current.authorId !== actor
    || !positive(current.version) || !id(current.state) || (current.version === 1 && current.state !== 'pending')) return null;
  if (isChange) {
    if (current.kind !== 'content' || current.reviewerId !== reviewer || prior.state !== '待确认'
      || !['pending', 'approved', 'rejected', 'withdrawn'].includes(current.state)) return null;
    return { changeId: proposalId, version: 1, state: prior.state };
  }
  if (current.approverId !== reviewer || !id(prior.stageId) || current.stageId !== prior.stageId
    || !['pending', 'effective', 'rejected', 'superseded', 'withdrawn'].includes(current.state)
    || !isCnyFen(prior.serviceFen) || !isCnyFen(prior.expenseFen) || current.serviceFen !== prior.serviceFen
    || current.expenseFen !== prior.expenseFen) return null;
  return { stageId: prior.stageId, feeVersionId: proposalId, version: 1, serviceFen: prior.serviceFen, expenseFen: prior.expenseFen };
}

async function currentTerms<T>(p: Ports<T>, tx: T, trade: Row) {
  if (!id(trade.termsId)) return null;
  const terms = await p.readTerms(tx, trade.termsId);
  if (!row(terms) || terms._id !== trade.termsId || terms.tradeId !== trade._id || terms.demandId !== trade.objectId
    || terms.demandRevisionId !== trade.demandRevisionId || terms.dueAt !== trade.dueAt || terms.policyId !== trade.policyId
    || !await hasVerifiedRepairTermsRevision(tx, trade, terms, p.readTerms)) return null;
  return terms;
}

function withdrawalValue(isChange: boolean, version: number, tradeVersion: number) {
  const value = { state: '撤回', version } as const;
  return isChange ? { ...value, tradeVersion } : value;
}

function sameSnapshot(before: Row, after: unknown, patch: Row = {}) {
  if (!row(after)) return false;
  const expected: Row = { ...before, ...patch };
  return Object.keys(expected).length === Object.keys(after).length
    && Object.keys(expected).every(key => Object.hasOwn(after, key) && JSON.stringify(after[key]) === JSON.stringify(expected[key]));
}

async function withdrawalScope<T>(p: Ports<T>, tx: T, trade: Row, proposal: Row, actor: string, reviewer: string,
  isChange: boolean, now: number) {
  const tradeId = proposal.tradeId;
  const proposalId = proposal._id;
  if (!id(tradeId) || !id(proposalId) || trade.state !== 'active' || !positive(trade.version)
    || trade.version >= Number.MAX_SAFE_INTEGER || !positive(now) || !positive(trade.dueAt) || now > trade.dueAt
    || !positive(trade.confirmedAt) || now < trade.confirmedAt || !id(trade.objectId) || !positive(trade.round)
    || !pending(proposal, proposalId, tradeId, actor, reviewer, now) || proposal.version !== 1
    || proposal.feeVersionId != null || proposal.expectedFeeVersion != null || proposal.linkedChangeId != null
    || trade.pendingCancelId != null || trade.pendingExtensionId != null || trade.openObjectionId != null || trade.feeObjectionId != null
    || (trade.pendingFeeId ?? null) !== (isChange ? null : proposalId)) return null;
  const facts = await p.proposal.readFacts(tx, tradeId);
  if (!currentScope(facts, trade, actor, reviewer) || facts.withdrawalSafe !== true || facts.counterpartVersion !== proposal.version
    || facts.pendingChangeId !== (isChange ? proposalId : null) || facts.pendingFeeId !== (isChange ? null : proposalId)) return null;
  const terms = await currentTerms(p, tx, trade);
  if (!terms || !id(terms._id)) return null;
  // The first proposal ID is derived from its own receipt. A bound second item has no standalone receipt.
  const suffix = isChange ? '_change' : '_fee';
  if (!proposalId.endsWith(suffix)) return null;
  const sourceId = proposalId.slice(0, -suffix.length);
  if (!/^idem_v1_[a-f0-9]{64}$/.test(sourceId)) return null;
  const source = await p.readReceipt(tx, sourceId);
  if (!row(source) || source._id !== sourceId || source.accountId !== actor || source.objectId !== tradeId
    || source.operation !== (isChange ? 'trade.proposeChange' : 'fee.propose') || source.standalone !== true
    || !id(source.requestId) || typeof source.digest !== 'string' || !/^[a-f0-9]{64}$/.test(source.digest)
    || !positive(source.tradeVersion) || source.tradeVersion > trade.version || !positive(source.proposedAt)
    || source.proposedAt < trade.confirmedAt || source.proposedAt > now || !recoverFirst(source, proposal, actor, reviewer)) return null;
  if (isChange) {
    if (!row(proposal.proposal) || !id(proposal.proposal.content) || !matchesChange(proposal, terms._id, proposal.proposal.content)
      || proposal.receivedAt !== source.proposedAt || proposal.objectionId != null || proposal.imageIds != null) return null;
    return { facts, terms, source };
  }
  if (!id(proposal.stageId) || !Array.isArray(proposal.items) || proposal.items.some(item => !row(item) || item.proofIds != null)
    || !isCnyFen(proposal.serviceFen) || !isCnyFen(proposal.expenseFen)
    || !isCnyFen(facts.otherStagesFen + proposal.serviceFen + proposal.expenseFen)) return null;
  const stage = await p.readStage(tx, proposal.stageId);
  if (!row(stage) || stage._id !== proposal.stageId || stage.tradeId !== tradeId) return null;
  const active = id(stage.activeVersionId) ? await p.readFee(tx, stage.activeVersionId) : null;
  if (stage.activeVersionId != null && (!row(active) || active._id !== stage.activeVersionId || active.stageId !== stage._id
    || active.tradeId !== tradeId || active.state !== 'effective' || !positive(active.version)
    || !isCnyFen(active.serviceFen) || !isCnyFen(active.expenseFen))) return null;
  const settlement = await p.readSettlement(tx, tradeId);
  if (settlement !== null && (!row(settlement) || settlement.tradeId !== tradeId || settlement.termsId !== trade.termsId)) return null;
  return { facts, terms, source, stage, active, settlement };
}

export function createRepairProposalWithdrawal<T>(p: Ports<T>) {
  return async (input: unknown, lookup: boolean) => {
    const query = lookup ? parseOperationResultQuery(input) : null;
    const command = lookup ? null : parseRepairProposalWithdrawal(input);
    const envelope = command ?? query;
    if (!envelope) return null;
    const { requestId, objectId: proposalId } = envelope;
    const operation = command?.operation ?? query?.payload.module + '.' + query?.payload.originalOperation;
    const key = command?.operationKey ?? query?.payload.originalOperationKey;
    if (!key || (operation !== 'trade.withdrawChange' && operation !== 'fee.withdraw')) return null;
    const isChange = operation === 'trade.withdrawChange';
    const reject = (code: string) => ({ status: 'rejected', requestId, error: { requestId, category: 'business-rejected', code } } as const);
    const closed = isChange ? 'CHANGE_CLOSED' : 'FEE_ALREADY_DECIDED';
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      const readProposal = isChange ? p.readChange : p.readFee;
      const proposal = await readProposal(tx, proposalId);
      if (!actor || !row(proposal) || proposal._id !== proposalId || proposal.authorId !== actor || !id(proposal.tradeId)) {
        return reject('ACCESS_DENIED');
      }
      const tradeId = proposal.tradeId;
      const trade = await p.readTrade(tx, tradeId);
      if (!row(trade) || trade._id !== tradeId || trade.contactAccessVersion !== 1 || !positive(trade.version)
        || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
        || (trade.publisherAccountId !== actor && trade.applicantAccountId !== actor)) return reject('ACCESS_DENIED');
      const reviewer = trade.publisherAccountId === actor ? trade.applicantAccountId : trade.publisherAccountId;
      if (isChange ? proposal.kind !== 'content' || proposal.reviewerId !== reviewer : proposal.approverId !== reviewer) {
        return reject('ACCESS_DENIED');
      }
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, proposalId]), operation: 'public.' + operation, operationKey: key }, p.sha256);
      if (!claim.ok) return reject('INVALID_FIELD');
      const digest = command && p.sha256(JSON.stringify([command.expectedVersion]));
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.operation !== operation || prior.accountId !== actor
          || prior.objectId !== proposalId || prior.tradeId !== tradeId || !id(prior.requestId) || !positive(prior.withdrawnAt)
          || !positive(prior.tradeVersion) || trade.version < prior.tradeVersion
          || proposal.state !== 'withdrawn' || proposal.version !== 2 || proposal.withdrawnAt !== prior.withdrawnAt
          || prior.digest !== p.sha256(JSON.stringify([proposal.version - 1]))
          || !sameSnapshot(withdrawalValue(isChange, proposal.version, prior.tradeVersion), prior.value)) return reject('RESULT_NOT_VISIBLE');
        if (command && prior.digest !== digest) return reject('OPERATION_KEY_CONFLICT');
        const value = withdrawalValue(isChange, proposal.version, prior.tradeVersion);
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
      }
      if (!command) return { status: 'unknown', requestId } as const;
      if (!p.proposal.withdrawFirst || proposal.version !== command.expectedVersion || !digest || !/^[a-f0-9]{64}$/.test(digest)) return reject(closed);
      const now = p.nowMilliseconds();
      const scope = await withdrawalScope(p, tx, trade, proposal, actor, reviewer, isChange, now);
      if (!scope || !id(trade.objectId) || !positive(trade.round)) return reject(closed);
      await claimAccountWriteControl(tx, actor, p);
      await claimAccountWriteControl(tx, reviewer, p);
      const tradeVersion = trade.version + 1;
      const version = command.expectedVersion + 1;
      if (await p.proposal.withdrawFirst(tx, { operation, proposalId, proposalVersion: command.expectedVersion,
        tradeId, tradeVersion: trade.version, actor, at: now }) !== 1
        || !sameSnapshot(proposal, await readProposal(tx, proposalId), { state: 'withdrawn', version, withdrawnAt: now })
        || !sameSnapshot(trade, await p.readTrade(tx, tradeId), { version: tradeVersion, pendingFeeId: null })
        || !sameSnapshot(scope.facts, await p.proposal.readFacts(tx, tradeId), { tradeVersion, pendingFeeId: null, pendingChangeId: null, counterpartVersion: null })
        || !id(scope.terms._id) || !sameSnapshot(scope.terms, await p.readTerms(tx, scope.terms._id))
        || !id(scope.source._id) || !sameSnapshot(scope.source, await p.readReceipt(tx, scope.source._id))
        || (scope.stage && (!id(scope.stage._id) || !sameSnapshot(scope.stage, await p.readStage(tx, scope.stage._id))
          || (row(scope.active) && (!id(scope.active._id) || !sameSnapshot(scope.active, await p.readFee(tx, scope.active._id))))
          || JSON.stringify(scope.settlement) !== JSON.stringify(await p.readSettlement(tx, tradeId))))) {
        throw new Error('PROPOSAL_WITHDRAW_UNCONFIRMED');
      }
      const value = withdrawalValue(isChange, version, tradeVersion);
      const receiptId = claim.documentId;
      await p.createReceipt(tx, receiptId, { _id: receiptId, accountId: actor, objectId: proposalId, tradeId, operation,
        requestId, digest, tradeVersion, withdrawnAt: now, value });
      await p.notify(tx, { operation, tradeId, objectId: trade.objectId, round: trade.round, receiptId, proposalId,
        version, recipientId: reviewer, requestId, at: now });
      return { status: 'succeeded', requestId, value } as const;
    });
  };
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
          || prior.operation !== operation || !id(prior.requestId) || !positive(prior.tradeVersion)
          || !positive(trade.version) || trade.version < prior.tradeVersion
          || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest)) return reject('RESULT_NOT_VISIBLE');
        if (proposal && digest !== prior.digest) return reject('OPERATION_KEY_CONFLICT');
        if (prior.standalone === true) {
          const proposalId = operation === 'trade.proposeChange' ? prior.changeId : prior.feeVersionId;
          if (!id(proposalId)) return reject('RESULT_NOT_VISIBLE');
          const current = operation === 'trade.proposeChange' ? await p.readChange(tx, proposalId) : await p.readFee(tx, proposalId);
          const value = recoverFirst(prior, current, actor, reviewer);
          if (!value) return reject('RESULT_NOT_VISIBLE');
          const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
          return proposal ? original : { status: 'succeeded', requestId, value: { original } } as const;
        }
        if (prior.standalone !== undefined || !id(prior.changeId) || !id(prior.feeId) || !positive(prior.changeVersion)
          || !positive(prior.feeVersion) || !id(prior.stageId)) return reject('RESULT_NOT_VISIBLE');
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
      const terms = await currentTerms(p, tx, trade);
      const facts = await p.proposal.readFacts(tx, tradeId);
      if (!terms || !currentScope(facts, trade, actor, reviewer)) return reject('PROPOSAL_FACTS_UNCONFIRMED');
      const isChange = proposal.operation === 'trade.proposeChange';
      if (isChange ? !proposal.linkedFeeVersionId : !proposal.linkedChangeId) {
        const value = await createFirst(p, tx, proposal, trade, terms, facts, actor, reviewer, now, claim.documentId, digest);
        return value ? { status: 'succeeded', requestId, value } as const : reject('PROPOSAL_STALE');
      }
      if (!positive(facts.counterpartVersion) || facts.counterpartVersion >= Number.MAX_SAFE_INTEGER) return reject('PROPOSAL_STALE');
      const feeId = isChange ? proposal.linkedFeeVersionId : claim.documentId + '_fee';
      const changeId = isChange ? claim.documentId + '_change' : proposal.linkedChangeId;
      if (!id(feeId) || !id(changeId)) return reject('PROPOSAL_STALE');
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
        if (!row(stage) || !await validStage(p, tx, stage, stageId, tradeId)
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
        || updated.objectId !== trade.objectId || updated.round !== trade.round || updated.contactAccessVersion !== trade.contactAccessVersion
        || updated.publisherAccountId !== trade.publisherAccountId || updated.applicantAccountId !== trade.applicantAccountId
        || !pending(change, changeId, tradeId, actor, reviewer, now) || change.version !== changeVersion
        || !matchesChange(change, trade.termsId, content) || change.feeVersionId !== feeId || change.expectedFeeVersion !== feeVersion
        || !pending(fee, feeId, tradeId, actor, reviewer, now) || fee.version !== feeVersion || fee.linkedChangeId !== changeId
        || fee.stageId !== stageId || fee.serviceFen !== serviceFen || fee.expenseFen !== expenseFen
        || (isChange ? fee.expiresAt !== opposite.expiresAt || fee.name !== opposite.name || fee.willingToAdvance !== opposite.willingToAdvance
          || fee.advanceLimitFen !== opposite.advanceLimitFen || JSON.stringify(fee.items) !== JSON.stringify(opposite.items)
          : change.receivedAt !== opposite.receivedAt || change.expiresAt !== opposite.expiresAt || !matchesFee(fee, proposal))
        || !row(updatedStage) || updatedStage._id !== stageId || updatedStage.tradeId !== tradeId
        || updatedStage.activeVersionId !== (row(stage) ? stage.activeVersionId : undefined)
        || !row(decision) || decision.tradeId !== tradeId || decision.tradeVersion !== updated.version || decision.termsId !== trade.termsId
        || decision.kind !== 'linked-content' || decision.complete !== true || decision.feeId !== feeId || decision.feeVersion !== feeVersion
        || decision.linkedChangeId !== changeId || decision.linkedChangeVersion !== changeVersion) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      await recordProposal(p, tx, proposal, trade, actor, reviewer, now, claim.documentId, digest,
        isChange ? changeId : feeId, isChange ? changeVersion : feeVersion,
        { changeId, changeVersion, feeId, feeVersion, stageId, serviceFen, expenseFen });
      const value = isChange ? { changeId, version: changeVersion, state: '待确认' }
        : { stageId, feeVersionId: feeId, version: feeVersion, serviceFen, expenseFen };
      return { status: 'succeeded', requestId, value } as const;
    });
  };
}
