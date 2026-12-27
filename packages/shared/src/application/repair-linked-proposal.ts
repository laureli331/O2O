import { parseLinkedRepairProposal, parseRepairProposalWithdrawal, repairProofMaxBytes } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { contactVersion, hasVerifiedRepairTermsRevision, type ContactReadPorts } from './repair-trade-contact';
import type { RepairFeePorts } from './repair-fee';
import type { createRepairProofUpload } from './repair-proof-upload';
import { hasRepairSupplementAdmission, repairRevisionWindow, supplementEligibility, type RepairSupplementStore } from './repair-supplement';

type Proposal = NonNullable<ReturnType<typeof parseLinkedRepairProposal>>;
type Withdrawal = NonNullable<ReturnType<typeof parseRepairProposalWithdrawal>>;
type Row = Record<string, unknown>;
/** A confirmed transaction rollback is required before reporting an invalid proof as rejected. */
export class RepairProofRejected extends Error {}
interface LinkedWithdrawalPorts<T> {
  /** Complete list for this trade, round and pending fee. Missing evidence must fail closed. */
  readonly readProofScope: (tx: T, feeId: string) => Promise<unknown>;
  readonly readGrant: (tx: T, grantId: string) => Promise<unknown>;
  readonly withdraw: (tx: T, input: {
    tradeId: string; tradeVersion: number; changeId: string; changeVersion: number; feeId: string; feeVersion: number;
    actor: string; at: number; revoke: readonly { id: string; version: number }[];
  }) => Promise<unknown>;
}

interface OrdinaryStorage<T> {
  /** Insert a new stage only. The complete ordered stageIds belong to the trusted proposal scope. */
  readonly createStage?: (tx: T, stage: Row) => Promise<unknown>;
  readonly createFacts: (tx: T, facts: Row) => Promise<unknown>;
  readonly updateFacts: (tx: T, feeId: string, patch: Row) => Promise<unknown>;
  readonly updateScope: (tx: T, tradeId: string, patch: Row) => Promise<unknown>;
  readonly updateFee: (tx: T, feeId: string, patch: Row) => Promise<unknown>;
  readonly updateGrant: (tx: T, id: string, patch: Row) => Promise<unknown>;
}

export interface LinkedProposalPorts<T> {
  /** Local storage operations only. The shared service owns the decision facts and transitions. */
  readonly ordinary?: OrdinaryStorage<T>;
  readonly linkedWithdrawal?: LinkedWithdrawalPorts<T>;
  /** Complete current scope. For an empty scope both pending IDs and counterpartVersion must be null. */
  readonly readFacts: (tx: T, tradeId: string) => Promise<unknown>;
  /** Insert only the first proposal, advance the matching trade version and update the pending scope atomically. */
  readonly createFirst?: (tx: T, input: { proposal: Proposal; actor: string; reviewer: string; at: number;
    proposalId: string }) => Promise<unknown>;
  /** Compare both versions, close the proposal, clear its scope and revoke only the supplied grants atomically. */
  readonly withdrawFirst?: (tx: T, input: { operation: Withdrawal['operation']; proposalId: string; proposalVersion: number;
    tradeId: string; tradeVersion: number; actor: string; at: number;
    revoke?: readonly { id: string; version: number }[] }) => Promise<unknown>;
  readonly bind: (tx: T, binding: { proposal: Proposal; actor: string; reviewer: string; at: number; baseTermsId: string;
    previousVersion: number; changeId: string; feeId: string; stageId: string }) => Promise<unknown>;
}
export interface RepairProposalNotice {
  readonly operation: Proposal['operation'] | Withdrawal['operation'];
  readonly linkedWithdrawal?: true;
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
  readonly supplement?: RepairSupplementStore<T>;
  readonly readFile?: (tx: T, id: string) => Promise<unknown>;
  readonly readContactVersion: ContactReadPorts<T>['readContactVersion'];
  readonly bindProof?: ReturnType<typeof createRepairProofUpload<T>>['bind'];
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
    && (value.expiresAt === undefined || (positive(value.expiresAt)
      && (value.supplementSubmittedAt === undefined ? value.expiresAt > now : value.expiresAt >= now)));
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

function hasProofs(items: unknown) {
  return Array.isArray(items) && items.some(item => row(item) && item.proofIds !== undefined
    && (!Array.isArray(item.proofIds) || item.proofIds.length > 0));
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
  const receipt = { _id: receiptId, accountId: actor, objectId: tradeId, operation, requestId,
    digest, tradeVersion: proposal.expectedVersion + 1, proposedAt: at, ...result };
  await p.createReceipt(tx, receiptId, receipt);
  if (p.proposal.ordinary && !sameSnapshot(receipt, await p.readReceipt(tx, receiptId))) {
    throw new Error('PROPOSAL_RECEIPT_UNCONFIRMED');
  }
  await p.notify(tx, { tradeId, objectId: trade.objectId, round: trade.round, receiptId, proposalId, version,
    operation, requestId, recipientId: reviewer, at });
}

async function createFirst<T>(p: Ports<T>, tx: T, proposal: Proposal, trade: Row, terms: Row, facts: Row & { otherStagesFen: number },
  actor: string, reviewer: string, now: number, receiptId: string, digest: string, supplementDeadline?: number) {
  const tradeId = proposal.objectId;
  const isChange = proposal.operation === 'trade.proposeChange';
  const proposalId = receiptId + (isChange ? '_change' : '_fee');
  if (!p.proposal.createFirst || facts.counterpartVersion !== null || facts.pendingFeeId !== null || facts.pendingChangeId !== null
    || trade.pendingFeeId != null || (isChange ? proposal.baseTermsId !== trade.termsId
      : facts.stageIds === undefined && !isCnyFen(facts.otherStagesFen + proposal.serviceFen + proposal.expenseFen))) return null;
  const stageId = isChange ? undefined : proposal.stageId ?? receiptId + '_stage';
  const stage = stageId ? await p.readStage(tx, stageId) : null;
  const plan = isChange ? null : await prepareStage(p, tx, trade, facts, proposal, stage, stageId, now);
  if (!isChange && !plan) return null;
  const storage = isChange ? undefined : p.proposal.ordinary;
  const basis = plan?.basis;
  if (supplementDeadline !== undefined && (!storage || !basis || isChange
    || (supplementDeadline > 0 && (!row(basis.active) || !isCnyFen(basis.active.serviceFen) || proposal.serviceFen < basis.active.serviceFen)))) return null;
  await claimAccountWriteControl(tx, actor, p);
  await claimAccountWriteControl(tx, reviewer, p);
  const withProofs = !isChange && hasProofs(proposal.items);
  if (withProofs && !await p.bindProof?.(tx, trade, actor, reviewer, proposalId, proposal.items, true, supplementDeadline !== undefined)) {
    throw new RepairProofRejected();
  }
  if (plan) await writeStageScope(p, tx, tradeId, plan, facts);
  const input = isChange ? proposal : { ...proposal, stageId };
  if (await p.proposal.createFirst(tx, { proposal: input, actor, reviewer, at: now, proposalId }) !== 1) {
    throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
  }
  const expiry = supplementDeadline ? { expiresAt: now + repairRevisionWindow, supplementSubmittedAt: now } : {};
  if (supplementDeadline && (!Number.isSafeInteger(expiry.expiresAt)
    || await storage?.updateFee(tx, proposalId, expiry) !== 1)) throw new Error('SUPPLEMENT_DEADLINE_UNCONFIRMED');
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
    || !currentScope(nextFacts, updated, actor, reviewer) || nextFacts.otherStagesFen !== (basis?.otherStagesFen ?? facts.otherStagesFen)
    || nextFacts.counterpartVersion !== 1 || nextFacts.pendingFeeId !== (isChange ? null : proposalId)
    || nextFacts.pendingChangeId !== (isChange ? proposalId : null)
    || !pending(created, proposalId, tradeId, actor, reviewer, now) || created.version !== 1
    || (supplementDeadline !== undefined && (created.expiresAt !== expiry.expiresAt || created.supplementSubmittedAt !== expiry.supplementSubmittedAt))
    || (supplementDeadline !== undefined && (updated.endedAt !== trade.endedAt || updated.firstFeeAtEnd !== trade.firstFeeAtEnd
      || JSON.stringify(updated.commissionTerms) !== JSON.stringify(trade.commissionTerms)))
    || created.linkedChangeId != null || created.feeVersionId != null || created.expectedFeeVersion != null
    || (isChange ? !matchesChange(created, proposal.baseTermsId, proposal.content) || created.receivedAt !== now
      : created.kind === 'content' || created.stageId !== stageId || !matchesFee(created, proposal) || !row(nextStage) || !plan
        || (withProofs && !positive(created.revision))
        || !matchesStage(plan, nextStage, created))
    || !id(terms._id) || JSON.stringify(await p.readTerms(tx, terms._id)) !== JSON.stringify(terms)) {
    throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
  }
  const value = isChange ? { changeId: proposalId, version: 1, state: '待确认' }
    : { stageId, feeVersionId: proposalId, version: 1, serviceFen: proposal.serviceFen, expenseFen: proposal.expenseFen,
      ...(expiry.expiresAt === undefined ? {} : { expiresAt: expiry.expiresAt }) };
  if (storage && basis && !isChange) {
    const decision = { ...decisionBase(p, updated, terms, basis, proposalId, created, digest, basis.otherStagesFen),
      kind: 'independent-ordinary', feeVersion: 1 };
    if (await storage.createFacts(tx, decision) !== 1 || !sameSnapshot(decision, await p.readDecisionFacts(tx, tradeId, proposalId))) {
      throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
    }
  }
  await recordProposal(p, tx, proposal, trade, actor, reviewer, now, receiptId, digest, proposalId, value.version,
    { standalone: true, ...value, ...stageReceipt(nextStage, created),
      ...(withProofs ? { proofDigest: p.sha256(JSON.stringify(proposal.items)) } : {}) });
  if (storage && !await ordinaryScope(p, tx, updated, created, now, supplementDeadline !== undefined)) throw new Error('PROPOSAL_CREATE_UNCONFIRMED');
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
    || !['pending', 'effective', 'rejected', 'superseded', 'withdrawn', 'expired'].includes(current.state)
    || (prior.expiresAt !== undefined && (!positive(prior.expiresAt) || current.expiresAt !== prior.expiresAt))
    || !isCnyFen(prior.serviceFen) || !isCnyFen(prior.expenseFen) || current.serviceFen !== prior.serviceFen
    || current.expenseFen !== prior.expenseFen) return null;
  return { stageId: prior.stageId, feeVersionId: proposalId, version: 1, serviceFen: prior.serviceFen, expenseFen: prior.expenseFen,
    ...(prior.expiresAt === undefined ? {} : { expiresAt: prior.expiresAt }) };
}

function stageReceipt(stage: unknown, fee: Row) {
  return row(stage) && positive(stage.stageNo) ? { stageNo: stage.stageNo, revision: fee.revision } : {};
}

async function verifiedStageReceipt<T>(p: Ports<T>, tx: T, prior: Row, fee: Row) {
  if (!p.proposal.ordinary && prior.stageNo === undefined && prior.revision === undefined) return true;
  if (!id(fee.stageId)) return false;
  const stage = await p.readStage(tx, fee.stageId);
  if (!row(stage) || stage._id !== fee.stageId || stage.tradeId !== fee.tradeId) return false;
  if (stage.stageNo === undefined) return prior.stageNo === undefined && prior.revision === undefined;
  return positive(stage.stageNo) && prior.stageNo === stage.stageNo && positive(fee.revision) && prior.revision === fee.revision
    && Array.isArray(stage.historyIds) && stage.historyIds[stage.historyIds.length - fee.revision] === fee._id;
}

async function currentTerms<T>(p: Pick<Ports<T>, 'readTerms'>, tx: T, trade: Row) {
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

function proposalSourceId(proposalId: string, isChange: boolean) {
  const suffix = isChange ? '_change' : '_fee';
  const source = proposalId.slice(0, -suffix.length);
  return proposalId.endsWith(suffix) && /^idem_v1_[a-f0-9]{64}$/.test(source) ? source : null;
}

async function proposalSource<T>(p: Pick<Ports<T>, 'readReceipt'>, tx: T, proposalId: string, isChange: boolean, trade: Row, actor: string, now: number) {
  const sourceId = proposalSourceId(proposalId, isChange);
  if (!sourceId || !positive(trade.version) || !positive(trade.confirmedAt)) return null;
  const source = await p.readReceipt(tx, sourceId);
  if (!row(source) || source._id !== sourceId || source.accountId !== actor || source.objectId !== trade._id
    || source.operation !== (isChange ? 'trade.proposeChange' : 'fee.propose')
    || !id(source.requestId) || typeof source.digest !== 'string' || !/^[a-f0-9]{64}$/.test(source.digest)
    || !positive(source.tradeVersion) || source.tradeVersion > trade.version || !positive(source.proposedAt)
    || source.proposedAt < trade.confirmedAt || source.proposedAt > now) return null;
  return source;
}

async function feeAgreement<T>(p: Pick<Ports<T>, 'readStage' | 'readFee' | 'readSettlement'>, tx: T, trade: Row, fee: Row, otherStagesFen: number) {
  if (!id(trade._id) || !id(fee.stageId)
    || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen)
    || !isCnyFen(otherStagesFen + fee.serviceFen + fee.expenseFen)) return null;
  const stage = await p.readStage(tx, fee.stageId);
  if (!row(stage) || stage._id !== fee.stageId || stage.tradeId !== trade._id) return null;
  const active = id(stage.activeVersionId) ? await p.readFee(tx, stage.activeVersionId) : null;
  if (stage.activeVersionId != null && (!row(active) || active._id !== stage.activeVersionId || active.stageId !== stage._id
    || active.tradeId !== trade._id || active.state !== 'effective' || !positive(active.version)
    || !isCnyFen(active.serviceFen) || !isCnyFen(active.expenseFen))) return null;
  const settlement = await p.readSettlement(tx, trade._id);
  if (settlement !== null && (!row(settlement) || settlement.tradeId !== trade._id || settlement.termsId !== trade.termsId)) return null;
  return { stage, active, settlement };
}

async function withdrawalScope<T>(p: Ports<T>, tx: T, trade: Row, proposal: Row, actor: string, reviewer: string,
  isChange: boolean, now: number) {
  const tradeId = proposal.tradeId;
  const proposalId = proposal._id;
  if (!id(tradeId) || !id(proposalId) || !pending(proposal, proposalId, tradeId, actor, reviewer, now) || proposal.version !== 1
    || proposal.feeVersionId != null || proposal.expectedFeeVersion != null || proposal.linkedChangeId != null
    || (trade.pendingFeeId ?? null) !== (isChange ? null : proposalId)) return null;
  const withProofs = !isChange && hasProofs(proposal.items);
  const standalone = withProofs ? await standaloneProofs(p, tx, trade, proposal, now) : null;
  if (withProofs && !standalone) return null;
  const facts = standalone ? standalone.facts : await p.proposal.readFacts(tx, tradeId);
  if (!currentScope(facts, trade, actor, reviewer) || (!withProofs && facts.withdrawalSafe !== true) || facts.counterpartVersion !== proposal.version
    || facts.pendingChangeId !== (isChange ? proposalId : null) || facts.pendingFeeId !== (isChange ? null : proposalId)) return null;
  const terms = await currentTerms(p, tx, trade);
  if (!terms || !id(terms._id)) return null;
  const source = standalone ? standalone.source : await proposalSource(p, tx, proposalId, isChange, trade, actor, now);
  if (!source || source.standalone !== true || !recoverFirst(source, proposal, actor, reviewer)) return null;
  if (isChange) {
    if (!row(proposal.proposal) || !id(proposal.proposal.content) || !matchesChange(proposal, terms._id, proposal.proposal.content)
      || proposal.receivedAt !== source.proposedAt || proposal.objectionId != null || proposal.imageIds != null) return null;
    return { facts, terms, source };
  }
  if (!Array.isArray(proposal.items) || proposal.items.some(item => !row(item))) return null;
  if (withProofs ? !await p.bindProof?.(tx, trade, actor, reviewer, proposalId, proposal.items, false)
    : source.proofDigest !== undefined) return null;
  const agreement = await feeAgreement(p, tx, trade, proposal, facts.otherStagesFen);
  const ordinary = p.proposal.ordinary ? await ordinaryScope(p, tx, trade, proposal, now) : null;
  if (p.proposal.ordinary && !ordinary) return null;
  return agreement && { facts, terms, source, ...agreement, ordinary, evidence: standalone?.evidence };
}

export async function validLinkedWithdrawalReceipt(receipt: Row, readReceipt: (id: string) => Promise<unknown>) {
  const { changeId, feeId, changeVersion, feeVersion, tradeVersion } = receipt;
  if (!id(changeId) || !id(feeId) || !positive(tradeVersion)
    || !((changeVersion === 3 && feeVersion === 2) || (changeVersion === 2 && feeVersion === 3))
    || !(receipt.operation === 'trade.withdrawChange' ? receipt.objectId === changeId
      : receipt.operation === 'fee.withdraw' && receipt.objectId === feeId)) return false;
  const contentSource = proposalSourceId(changeId, true);
  const feeSource = proposalSourceId(feeId, false);
  if (!contentSource || !feeSource || contentSource === feeSource) return false;
  const bindingId = changeVersion === 2 ? contentSource : feeSource;
  const binding = await readReceipt(bindingId);
  return row(binding) && binding._id === bindingId && binding.standalone === undefined
    && binding.operation === (changeVersion === 2 ? 'trade.proposeChange' : 'fee.propose')
    && binding.accountId === receipt.accountId && binding.objectId === receipt.tradeId
    && binding.tradeVersion === tradeVersion - 1 && binding.changeId === changeId && binding.feeId === feeId
    && binding.changeVersion === changeVersion - 1 && binding.feeVersion === feeVersion - 1;
}

async function linkedRecovery<T>(p: Ports<T>, tx: T, prior: Row, trade: Row, actor: string, reviewer: string) {
  if (!await validLinkedWithdrawalReceipt(prior, key => p.readReceipt(tx, key)) || !id(prior.changeId) || !id(prior.feeId)
    || prior.round !== trade.round || prior.demandId !== trade.objectId) return false;
  const change = await p.readChange(tx, prior.changeId);
  const fee = await p.readFee(tx, prior.feeId);
  return row(change) && row(fee) && change._id === prior.changeId && fee._id === prior.feeId
    && change.tradeId === trade._id && fee.tradeId === trade._id && change.kind === 'content'
    && change.authorId === actor && fee.authorId === actor && change.reviewerId === reviewer && fee.approverId === reviewer
    && change.state === 'withdrawn' && fee.state === 'withdrawn' && change.version === prior.changeVersion
    && fee.version === prior.feeVersion && positive(fee.version) && change.expectedFeeVersion === fee.version - 1
    && change.feeVersionId === fee._id && fee.linkedChangeId === change._id
    && change.withdrawnAt === prior.withdrawnAt && fee.withdrawnAt === prior.withdrawnAt;
}

export async function proofGrants<T>(ports: LinkedWithdrawalPorts<T>, tx: T, trade: Row, feeId: string, actor: string, reviewer: string) {
  const proof = await ports.readProofScope(tx, feeId);
  if (!row(proof) || proof.complete !== true || proof.tradeId !== trade._id || proof.round !== trade.round
    || proof.feeVersionId !== feeId || !Array.isArray(proof.grantIds) || !proof.grantIds.every(id)
    || new Set(proof.grantIds).size !== proof.grantIds.length) return null;
  const grants = [];
  for (const key of proof.grantIds) {
    const grant = await ports.readGrant(tx, key);
    if (!row(grant) || grant._id !== key || !positive(grant.version) || grant.version >= Number.MAX_SAFE_INTEGER
      || grant.tradeId !== trade._id || grant.feeVersionId !== feeId || grant.scope !== '当次凭据'
      || (grant.round !== undefined && grant.round !== trade.round)
      || !((grant.viewerId === actor && grant.subjectId === reviewer) || (grant.viewerId === reviewer && grant.subjectId === actor))
      || !id(grant.state) || !['生效', '撤销', '过期'].includes(grant.state) || (grant.state === '生效' && grant.revokedAt != null)) return null;
    grants.push({ id: key, version: grant.version, grant });
  }
  return { proof, grants };
}

export function matchesUploadedProofs(fee: Row, evidence: NonNullable<Awaited<ReturnType<typeof proofGrants>>>) {
  const { proof, grants } = evidence;
  if (!Array.isArray(fee.items) || !id(fee._id)) return false;
  const ids = fee.items.flatMap(item => row(item) && Array.isArray(item.proofIds) ? item.proofIds : []);
  return ids.length > 0 && ids.every(id) && new Set(ids).size === ids.length
    && proof._id === fee._id && JSON.stringify(proof.fileIds) === JSON.stringify(ids)
    && grants.length === 2 && grants.every(({ grant, id: key }, index) => key === fee._id + '_proof_' + index
      && grant.viewerId === (index === 0 ? fee.authorId : fee.approverId) && grant.state === '生效'
      && grant.round === proof.round && grant.proofId === undefined && grant.requestId == null
      && positive(grant.contactVersion) && positive(grant.grantedAt));
}

/** A pending fee may use its own grants only while the original proposal and both parties still match. */
export async function standaloneProofs<T>(p: Pick<Ports<T>, 'proposal' | 'readReceipt' | 'sha256' | 'readContactVersion'>,
  tx: T, trade: Row, fee: Row, now: number, currentFacts?: unknown) {
  const { _id: feeId, authorId: actor, approverId: reviewer } = fee;
  const ports = p.proposal.linkedWithdrawal;
  if (!ports || !id(trade._id) || !id(feeId) || !id(actor) || !id(reviewer) || !positive(fee.revision)
    || trade.pendingFeeId !== feeId || !pending(fee, feeId, trade._id, actor, reviewer, now) || fee.version !== 1
    || fee.kind === 'content' || fee.linkedChangeId != null || fee.feeVersionId != null || fee.expectedFeeVersion != null
    || fee.withdrawnAt != null || fee.decidedAt != null || (fee.round !== undefined && fee.round !== trade.round)) return null;
  const facts = currentFacts ?? await p.proposal.readFacts(tx, trade._id);
  if (!currentScope(facts, trade, actor, reviewer) || facts.pendingFeeId !== feeId || facts.pendingChangeId !== null
    || facts.counterpartVersion !== fee.version || (facts.round !== undefined && facts.round !== trade.round)) return null;
  const source = await proposalSource(p, tx, feeId, false, trade, actor, now);
  if (!source || source.standalone !== true || source.tradeVersion !== trade.version || !recoverFirst(source, fee, actor, reviewer)
    || source.proofDigest !== p.sha256(JSON.stringify(fee.items))) return null;
  const evidence = await proofGrants(ports, tx, trade, feeId, actor, reviewer);
  if (!evidence || !matchesUploadedProofs(fee, evidence)) return null;
  for (const { grant } of evidence.grants) {
    if (!id(grant.subjectId) || !positive(grant.grantedAt) || !positive(trade.confirmedAt)
      || grant.grantedAt < trade.confirmedAt || grant.grantedAt > now
      || (grant.expiresAt !== undefined && (!positive(grant.expiresAt) || grant.expiresAt <= now))
      || contactVersion(await p.readContactVersion(tx, grant.subjectId), grant.subjectId) !== grant.contactVersion) return null;
  }
  return { facts, source, evidence };
}

async function linkedScope<T>(p: Ports<T>, tx: T, trade: Row, proposal: Row, actor: string, reviewer: string,
  isChange: boolean, now: number) {
  const ports = p.proposal.linkedWithdrawal;
  const tradeId = trade._id;
  const changeId = isChange ? proposal._id : proposal.linkedChangeId;
  const feeId = isChange ? proposal.feeVersionId : proposal._id;
  if (!ports || !id(tradeId) || !id(changeId) || !id(feeId) || trade.pendingFeeId !== feeId) return null;
  const change = isChange ? proposal : await p.readChange(tx, changeId);
  const fee = isChange ? await p.readFee(tx, feeId) : proposal;
  if (!pending(change, changeId, tradeId, actor, reviewer, now) || !pending(fee, feeId, tradeId, actor, reviewer, now)
    || !((change.version === 2 && fee.version === 1) || (change.version === 1 && fee.version === 2))
    || change.feeVersionId !== feeId || change.expectedFeeVersion !== fee.version || fee.linkedChangeId !== changeId
    || change.linkedChangeId != null || fee.feeVersionId != null || fee.expectedFeeVersion != null || fee.kind === 'content'
    || (change.round !== undefined && change.round !== trade.round) || (fee.round !== undefined && fee.round !== trade.round)
    || !id(trade.termsId) || !row(change.proposal) || !id(change.proposal.content)
    || !matchesChange(change, trade.termsId, change.proposal.content) || change.objectionId != null || change.imageIds != null
    || change.decidedAt != null || fee.decidedAt != null || change.withdrawnAt != null || fee.withdrawnAt != null) return null;
  const facts = await p.proposal.readFacts(tx, tradeId);
  const decision = await p.readDecisionFacts(tx, tradeId, feeId);
  if (!currentScope(facts, trade, actor, reviewer) || facts.pendingChangeId !== changeId || facts.pendingFeeId !== feeId
    || facts.counterpartVersion !== null || (facts.round !== undefined && facts.round !== trade.round)
    || !row(decision) || decision.tradeId !== tradeId || decision.tradeVersion !== trade.version || decision.termsId !== trade.termsId
    || decision.kind !== 'linked-content' || decision.complete !== true || decision.decideAllowed !== true
    || decision.feeId !== feeId || decision.feeVersion !== fee.version || decision.linkedChangeId !== changeId
    || decision.linkedChangeVersion !== change.version || (decision.round !== undefined && decision.round !== trade.round)) return null;
  const terms = await currentTerms(p, tx, trade);
  const agreement = await feeAgreement(p, tx, trade, fee, facts.otherStagesFen);
  if (!terms || !agreement || (!p.proposal.ordinary && (!id(agreement.stage.activeVersionId) || !row(agreement.active)))
    || !row(agreement.settlement)
    || !id(fee.stageId) || (!p.proposal.ordinary && fee.stageId === proposalSourceId(feeId, false) + '_stage')
    || !Array.isArray(fee.items) || !fee.items.length || fee.items.length > 20 || !id(fee.name) || typeof fee.willingToAdvance !== 'boolean'
    || (fee.willingToAdvance ? !isCnyFen(fee.advanceLimitFen) : fee.advanceLimitFen !== undefined)) return null;
  let serviceFen = 0, expenseFen = 0;
  for (const [index, item] of fee.items.entries()) {
    if (!row(item) || item.lineNo !== index + 1 || !id(item.name) || !isCnyFen(item.amountFen)) return null;
    if (item.proofIds !== undefined && (item.kind !== '实际支出' || !Array.isArray(item.proofIds)
      || item.proofIds.length > 3 || !item.proofIds.every(id))) return null;
    if (item.kind === '服务费') serviceFen += item.amountFen;
    else if (item.kind === '实际支出') expenseFen += item.amountFen;
    else return null;
  }
  if (fee.serviceFen !== serviceFen || fee.expenseFen !== expenseFen) return null;
  const contentSource = await proposalSource(p, tx, changeId, true, trade, actor, now);
  const feeSource = await proposalSource(p, tx, feeId, false, trade, actor, now);
  if (!contentSource || !feeSource || change.receivedAt !== contentSource.proposedAt) return null;
  const first = change.version === 2 ? contentSource : feeSource;
  const binding = change.version === 2 ? feeSource : contentSource;
  if (first.standalone !== true || !recoverFirst(first, change.version === 2 ? change : fee, actor, reviewer)
    || binding.standalone !== undefined || !positive(first.tradeVersion) || binding.tradeVersion !== first.tradeVersion + 1
    || binding.tradeVersion !== trade.version || !positive(first.proposedAt) || !positive(binding.proposedAt)
    || binding.proposedAt < first.proposedAt || binding.changeId !== changeId || binding.feeId !== feeId
    || binding.changeVersion !== change.version || binding.feeVersion !== fee.version || binding.stageId !== fee.stageId
    || binding.serviceFen !== fee.serviceFen || binding.expenseFen !== fee.expenseFen) return null;
  if (p.proposal.ordinary) {
    const ordinary = await ordinaryScope(p, tx, trade, fee, now);
    if (!ordinary) return null;
    return { ports, change, fee, changeId, feeId, decision, facts, terms, agreement, first, binding, ordinary,
      grants: ordinary.next.grants };
  }
  const evidence = await proofGrants(ports, tx, trade, feeId, actor, reviewer);
  if (!evidence) return null;
  if (feeSource.proofDigest !== undefined || evidence.proof.fileIds !== undefined) {
    if (feeSource.proofDigest !== p.sha256(JSON.stringify(fee.items)) || !matchesUploadedProofs(fee, evidence)) return null;
  }
  return { ports, change, fee, changeId, feeId, decision, facts, terms, agreement, first, binding, ...evidence };
}

async function verifyGrants<T>(ports: LinkedWithdrawalPorts<T> | undefined, tx: T, feeId: string,
  evidence: NonNullable<Awaited<ReturnType<typeof proofGrants>>>, revokedAt?: number, reason = '费用撤回') {
  if (!ports || !sameSnapshot(evidence.proof, await ports.readProofScope(tx, feeId))) {
    throw new Error('PROPOSAL_GRANTS_UNCONFIRMED');
  }
  for (const { id, version, grant } of evidence.grants) {
    const patch = revokedAt !== undefined && grant.state === '生效'
      ? { version: version + 1, revokedAt, reason, state: '撤销' } : {};
    if (!sameSnapshot(grant, await ports.readGrant(tx, id), patch)) throw new Error('PROPOSAL_GRANTS_UNCONFIRMED');
  }
}

type OrdinaryReads<T> = Pick<Ports<T>, 'readStage' | 'readFee' | 'readSettlement' | 'readTerms' | 'readReceipt'
  | 'readContactVersion' | 'readFile' | 'sha256' | 'proposal' | 'readDecisionFacts' | 'readChange'>;

/** The trusted scope includes every stage, including those whose first revision was declined or withdrawn. */
async function stageOrder<T>(p: OrdinaryReads<T>, tx: T, trade: Row, facts: Row, currentId: string, pendingId?: string) {
  const ids = facts.stageIds;
  if (!Array.isArray(ids) || !ids.every(id) || new Set(ids).size !== ids.length || !id(trade._id)) return null;
  const settlement = await p.readSettlement(tx, trade._id);
  if (!row(settlement) || settlement.tradeId !== trade._id || settlement.termsId !== trade.termsId) return null;
  let serviceFen = 0, expenseFen = 0;
  const stages = [];
  for (const [index, stageId] of ids.entries()) {
    const stage = await p.readStage(tx, stageId);
    if (!row(stage) || stage._id !== stageId || stage.tradeId !== trade._id || stage.stageNo !== index + 1
      || !id(stage.name) || Array.from(stage.name).length > 30 || !positive(stage.version)
      || !Array.isArray(stage.historyIds) || !stage.historyIds.length || !stage.historyIds.every(id)
      || new Set(stage.historyIds).size !== stage.historyIds.length) return null;
    if (stageId === currentId && pendingId && stage.historyIds[0] !== pendingId) return null;
    const history = [];
    for (const [offset, feeId] of stage.historyIds.entries()) {
      const fee = await p.readFee(tx, feeId);
      if (!row(fee) || fee._id !== feeId || fee.tradeId !== trade._id || fee.stageId !== stageId
        || fee.revision !== stage.historyIds.length - offset || !positive(fee.version)) return null;
      if (feeId === pendingId && stageId === currentId && !offset) {
        if (fee.state !== 'pending') return null;
      } else if (feeId === stage.activeVersionId) {
        if (fee.state !== 'effective' || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen)) return null;
        serviceFen += fee.serviceFen;
        expenseFen += fee.expenseFen;
      } else if (fee.state !== 'rejected' && fee.state !== 'withdrawn' && fee.state !== 'expired'
        && (fee.state !== 'superseded' || !id(stage.activeVersionId))) return null;
      if (feeId !== pendingId) history.push(fee);
    }
    if (stage.activeVersionId !== undefined && (!id(stage.activeVersionId) || !stage.historyIds.includes(stage.activeVersionId))) return null;
    stages.push({ stageId, stageNo: stage.stageNo, name: stage.name, version: stage.version, activeVersionId: stage.activeVersionId, history });
  }
  const unknown = serviceFen === 0 && expenseFen === 0 && stages.every(stage => stage.activeVersionId === undefined)
    && unknownRepairFeeAmounts(settlement);
  if ((!unknown && (settlement.serviceFen !== serviceFen || settlement.expenseFen !== expenseFen)) || !isCnyFen(serviceFen + expenseFen)) return null;
  return { ids, stages, digest: p.sha256(JSON.stringify(stages)), settlement, total: serviceFen + expenseFen };
}

async function prepareStage<T>(p: Ports<T>, tx: T, trade: Row, facts: Row & { otherStagesFen: number },
  proposal: Extract<Proposal, { operation: 'fee.propose' }>, stage: unknown, stageId: unknown, now: number) {
  if (!id(stageId) || !id(trade._id)) return null;
  const storage = p.proposal.ordinary;
  if (!proposal.stageId) {
    if (!storage?.createStage || stage !== null || proposal.baseFeeVersionId !== undefined) return null;
    const order = await stageOrder(p, tx, trade, facts, stageId);
    if (!order || order.ids.includes(stageId) || facts.otherStagesFen !== order.total
      || !isCnyFen(order.total + proposal.serviceFen + proposal.expenseFen)) return null;
    const insert: Row = { _id: stageId, tradeId: trade._id, stageNo: order.ids.length + 1, name: proposal.name,
      createdAt: now, updatedAt: now, version: 1, historyIds: [] };
    const orderDigest = p.sha256(JSON.stringify([...order.stages,
      { stageId, stageNo: insert.stageNo, name: insert.name, version: insert.version, history: [] }]));
    return { stage: insert, insert, revision: 1, basis: { stage: insert, settlement: order.settlement, active: null,
      baseFeeVersionId: null, baseVersion: null, orderDigest, otherStagesFen: facts.otherStagesFen } };
  }
  if (!row(stage) || !await validStage(p, tx, stage, stageId, trade._id)
    || (stage.activeVersionId ?? null) !== (proposal.baseFeeVersionId ?? null)) return null;
  if (!storage) return { stage };
  const basis = await ordinaryBasis(p, tx, trade, proposal, facts);
  if (!basis || (basis.active && !await ordinaryProofs(p, tx, trade, basis.active, now))) return null;
  return { stage, basis, revision: stage.stageNo !== undefined && Array.isArray(stage.historyIds) ? stage.historyIds.length + 1 : undefined };
}

async function writeStageScope<T>(p: Ports<T>, tx: T, tradeId: string, plan: NonNullable<Awaited<ReturnType<typeof prepareStage>>>, facts: Row) {
  if (!plan.basis?.orderDigest) return;
  const storage = p.proposal.ordinary;
  const stage = plan.insert;
  if (!storage || !Array.isArray(facts.stageIds)
    || (stage && (!storage.createStage || !id(stage._id) || await storage.createStage(tx, stage) !== 1
      || !sameSnapshot(stage, await p.readStage(tx, stage._id))))
    || await storage.updateScope(tx, tradeId, { otherStagesFen: plan.basis.otherStagesFen,
      ...(stage ? { stageIds: [...facts.stageIds, stage._id] } : {}) }) !== 1) {
    throw new Error('FEE_STAGE_UNCONFIRMED');
  }
}

function matchesStage(plan: NonNullable<Awaited<ReturnType<typeof prepareStage>>>, after: Row, fee: Row) {
  const before = plan.stage;
  if (plan.revision === undefined) return after._id === before._id && after.tradeId === before.tradeId
    && after.activeVersionId === before.activeVersionId;
  return fee.revision === plan.revision && Array.isArray(before.historyIds)
    && sameSnapshot(before, after, { historyIds: [fee._id, ...before.historyIds] });
}

function decisionBase<T>(p: OrdinaryReads<T>, trade: Row, terms: Row, basis: NonNullable<Awaited<ReturnType<typeof ordinaryBasis>>>,
  feeId: string, fee: Row, proposalDigest: string, otherStagesFen: number) {
  // Objection state can change while an ordinary supplement revision remains pending.
  const settlement = fee.supplementSubmittedAt === undefined ? basis.settlement : { ...basis.settlement, state: '补费中' };
  return { _id: feeId, feeId, tradeId: trade._id, tradeVersion: trade.version, termsId: trade.termsId,
    stageId: fee.stageId, baseFeeVersionId: basis.baseFeeVersionId, baseVersion: basis.baseVersion, otherStagesFen,
    ...(basis.orderDigest ? { orderDigest: basis.orderDigest, revision: fee.revision } : {}),
    termsDigest: p.sha256(JSON.stringify(terms)), baseDigest: p.sha256(JSON.stringify(basis.active)),
    settlementDigest: p.sha256(JSON.stringify(settlement)), detailDigest: p.sha256(JSON.stringify(fee.items)),
    feeDigest: p.sha256(JSON.stringify([fee.name, fee.willingToAdvance, fee.advanceLimitFen, fee.serviceFen, fee.expenseFen])),
    proposalDigest, complete: true, decideAllowed: true };
}

async function ordinaryBasis<T>(p: OrdinaryReads<T>, tx: T, trade: Row, fee: Row, facts: Row & { otherStagesFen: number }) {
  const preparing = !id(fee._id) && facts.stageIds !== undefined;
  const agreement = await feeAgreement(p, tx, trade, fee, preparing ? 0 : facts.otherStagesFen);
  if (!agreement || !row(agreement.settlement)) return null;
  const { active, settlement, stage } = agreement;
  const order = stage.stageNo !== undefined || facts.stageIds !== undefined
    ? await stageOrder(p, tx, trade, facts, String(stage._id), id(fee._id) ? fee._id : undefined) : null;
  if ((stage.stageNo !== undefined || facts.stageIds !== undefined) && (!id(stage._id) || !order?.ids.includes(stage._id)
    || (preparing && facts.otherStagesFen !== order.total))) return null;
  if (active === null) {
    const total = unknownRepairFeeAmounts(settlement) ? 0
      : isCnyFen(settlement.serviceFen) && isCnyFen(settlement.expenseFen) ? settlement.serviceFen + settlement.expenseFen : null;
    if (!order || stage.activeVersionId !== undefined || !order.ids.includes(String(stage._id)) || total !== facts.otherStagesFen) return null;
    return { active, settlement, stage, baseFeeVersionId: null, baseVersion: null, orderDigest: order.digest,
      otherStagesFen: facts.otherStagesFen };
  }
  if (!row(active)) return null;
  const { _id: baseFeeVersionId, version: baseVersion } = active;
  if (!id(baseFeeVersionId) || !positive(baseVersion) || baseVersion >= Number.MAX_SAFE_INTEGER) return null;
  if (!isCnyFen(active.serviceFen) || !isCnyFen(active.expenseFen) || !isCnyFen(settlement.serviceFen)
    || !isCnyFen(settlement.expenseFen) || settlement.serviceFen < active.serviceFen || settlement.expenseFen < active.expenseFen
    || !isCnyFen(settlement.serviceFen + settlement.expenseFen)) return null;
  const otherStagesFen = settlement.serviceFen + settlement.expenseFen - active.serviceFen - active.expenseFen;
  if ((!preparing && otherStagesFen !== facts.otherStagesFen) || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen)
    || !isCnyFen(otherStagesFen + fee.serviceFen + fee.expenseFen)) return null;
  return { active, settlement, stage, baseFeeVersionId, baseVersion, orderDigest: order?.digest, otherStagesFen };
}

async function ordinaryProofs<T>(p: OrdinaryReads<T>, tx: T, trade: Row, fee: Row, now: number) {
  const ports = p.proposal.linkedWithdrawal;
  if (!ports || !id(fee._id) || !Array.isArray(fee.items) || !fee.items.length || !id(fee.authorId) || !id(fee.approverId)
    || !((fee.authorId === trade.publisherAccountId && fee.approverId === trade.applicantAccountId)
      || (fee.authorId === trade.applicantAccountId && fee.approverId === trade.publisherAccountId))) return null;
  const feeId = fee._id;
  let serviceFen = 0, expenseFen = 0;
  for (const [index, item] of fee.items.entries()) {
    if (!row(item) || item.lineNo !== index + 1 || !id(item.name) || !isCnyFen(item.amountFen)
      || (item.proofIds !== undefined && (item.kind !== '实际支出' || !Array.isArray(item.proofIds)
        || item.proofIds.length > 3 || !item.proofIds.every(id)))) return null;
    if (item.kind === '服务费') serviceFen += item.amountFen;
    else if (item.kind === '实际支出') expenseFen += item.amountFen;
    else return null;
  }
  if (fee.items.length > 20 || serviceFen !== fee.serviceFen || expenseFen !== fee.expenseFen) return null;
  if (!hasProofs(fee.items)) return await ports.readProofScope(tx, feeId) === null ? { feeId, grants: [] } : null;
  const evidence = await proofGrants(ports, tx, trade, feeId, fee.authorId, fee.approverId);
  if (!evidence || !matchesUploadedProofs(fee, evidence) || !p.readFile || !positive(trade.confirmedAt)) return null;
  for (const { grant } of evidence.grants) {
    if (!id(grant.subjectId) || !positive(grant.grantedAt) || grant.grantedAt < trade.confirmedAt || grant.grantedAt > now
      || (grant.expiresAt !== undefined && (!positive(grant.expiresAt) || grant.expiresAt <= now))
      || contactVersion(await p.readContactVersion(tx, grant.subjectId), grant.subjectId) !== grant.contactVersion) return null;
  }
  const files = [];
  for (const fileId of fee.items.flatMap(item => row(item) && Array.isArray(item.proofIds) ? item.proofIds : [])) {
    if (!id(fileId)) return null;
    const file = await p.readFile(tx, fileId);
    if (!row(file) || file._id !== fileId || file.tradeId !== trade._id || file.round !== trade.round
      || file.feeVersionId !== feeId || file.ownerId !== fee.authorId || file.state !== '可用' || file.safetyState !== '通过'
      || file.purpose !== '交易凭据' || file.visibility !== '按对象授权' || file.version !== 4 || file.deletedAt != null
      || (file.mime !== 'image/png' && file.mime !== 'image/jpeg') || !positive(file.sizeBytes) || file.sizeBytes > repairProofMaxBytes
      || file.storageRef !== 'private/' + fileId || !id(file.contentDigest) || !/^[a-f0-9]{64}$/.test(file.contentDigest)
      || (file.expiresAt !== undefined && (!positive(file.expiresAt) || file.expiresAt <= now))) return null;
    files.push({ fileId, file });
  }
  return { feeId, ...evidence, files };
}

async function verifyOrdinaryProofs<T>(p: OrdinaryReads<T>, tx: T, value: NonNullable<Awaited<ReturnType<typeof ordinaryProofs>>>,
  revokedAt?: number, reason?: string) {
  if ('proof' in value && value.proof && value.files) {
    await verifyGrants(p.proposal.linkedWithdrawal, tx, value.feeId, { proof: value.proof, grants: value.grants }, revokedAt, reason);
    for (const { fileId, file } of value.files) {
      if (!sameSnapshot(file, await p.readFile?.(tx, fileId))) throw new Error('PROPOSAL_GRANTS_UNCONFIRMED');
    }
  } else if (await p.proposal.linkedWithdrawal?.readProofScope(tx, value.feeId) !== null) {
    throw new Error('PROPOSAL_GRANTS_UNCONFIRMED');
  }
}

function unknownRepairFeeAmounts(settlement: Row) {
  return (settlement.state === '待定' || settlement.state === '待确认')
    && settlement.serviceFen === undefined && settlement.expenseFen === undefined;
}

export async function ordinaryScope<T>(p: OrdinaryReads<T>, tx: T, trade: Row, fee: Row, now: number, supplement = false) {
  const { _id: feeId, authorId: actor, approverId: reviewer, linkedChangeId } = fee;
  const tradeId = trade._id;
  if (!id(tradeId) || !id(feeId) || !id(actor) || !id(reviewer) || !positive(trade.version)
    || (supplement ? trade.state !== 'ended' || !positive(trade.endedAt) || trade.endedAt > now || linkedChangeId != null
      : trade.state !== 'active' || trade.endedAt != null || !positive(trade.dueAt) || trade.dueAt < now)
    || trade.pendingFeeId !== feeId || !pending(fee, feeId, tradeId, actor, reviewer, now)
    || fee.kind === 'content' || fee.feeVersionId != null || fee.expectedFeeVersion != null || fee.withdrawnAt != null
    || fee.decidedAt != null || (fee.round !== undefined && fee.round !== trade.round)
    || (linkedChangeId != null ? !id(linkedChangeId) || ![1, 2].includes(fee.version) : fee.version !== 1)) return null;
  const versionAtProposal = supplement && trade.pendingFeeIdAtEnd === feeId && trade.terminalVersion === trade.version
    ? trade.version - 1 : trade.version;
  const factsTrade = { ...trade, version: versionAtProposal };
  const facts = await p.proposal.readFacts(tx, tradeId);
  const decision = await p.readDecisionFacts(tx, tradeId, feeId);
  if (!currentScope(facts, factsTrade, actor, reviewer) || facts.pendingFeeId !== feeId
    || facts.pendingChangeId !== (linkedChangeId ?? null) || facts.counterpartVersion !== (linkedChangeId ? null : 1)
    || (facts.round !== undefined && facts.round !== trade.round) || !row(decision)) return null;
  const terms = await currentTerms(p, tx, trade);
  const basis = await ordinaryBasis(p, tx, trade, fee, facts);
  const source = await proposalSource(p, tx, feeId, false, trade, actor, now);
  if (!terms || !basis || !source || !id(source.digest)
    || (basis.orderDigest && (source.stageNo !== basis.stage.stageNo || source.revision !== fee.revision))
    || !sameSnapshot(decisionBase(p, factsTrade, terms, basis, feeId, fee, source.digest, facts.otherStagesFen),
      decision, { kind: linkedChangeId ? 'linked-content' : 'independent-ordinary', feeVersion: fee.version, ...(linkedChangeId ? { linkedChangeId,
        linkedChangeVersion: 3 - fee.version, bindingDigest: decision.bindingDigest, contentDigest: decision.contentDigest } : {}) })
    || source.tradeVersion !== versionAtProposal - (fee.version === 2 ? 1 : 0)
    || source.proofDigest !== (hasProofs(fee.items) ? decision.detailDigest : undefined)) return null;
  const binding = id(linkedChangeId) ? await proposalSource(p, tx, linkedChangeId, true, trade, actor, now) : null;
  const contentFirst = !!linkedChangeId && fee.version === 1;
  if (!contentFirst && (source.standalone !== true || !recoverFirst(source, fee, actor, reviewer))) return null;
  if (id(linkedChangeId)) {
    const change = await p.readChange(tx, linkedChangeId);
    const second = contentFirst ? source : binding;
    if (!binding || !second || binding.digest !== decision.bindingDigest || binding.tradeVersion !== trade.version - (contentFirst ? 1 : 0)
      || !pending(change, linkedChangeId, tradeId, actor, reviewer, now) || change.version !== 3 - fee.version
      || change.receivedAt !== binding.proposedAt || change.feeVersionId !== feeId || change.expectedFeeVersion !== fee.version
      || !id(trade.termsId) || !row(change.proposal) || !id(change.proposal.content)
      || !matchesChange(change, trade.termsId, change.proposal.content) || decision.contentDigest !== p.sha256(JSON.stringify(change.proposal.content))
      || (contentFirst && (binding.standalone !== true || !recoverFirst(binding, change, actor, reviewer)))
      || second.standalone !== undefined || second.changeId !== linkedChangeId || second.changeVersion !== change.version
      || second.feeId !== feeId || second.feeVersion !== fee.version || second.stageId !== fee.stageId
      || (basis.orderDigest && (second.stageNo !== basis.stage.stageNo || second.revision !== fee.revision))
      || second.serviceFen !== fee.serviceFen || second.expenseFen !== fee.expenseFen) return null;
  }
  const next = await ordinaryProofs(p, tx, trade, fee, now);
  const old = basis.active ? await ordinaryProofs(p, tx, trade, basis.active, now) : null;
  const unknown = unknownRepairFeeAmounts(basis.settlement);
  const originalService = unknown ? 0 : basis.settlement.serviceFen;
  const originalExpense = unknown ? 0 : basis.settlement.expenseFen;
  if (!next || (basis.active && !old) || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen)
    || !isCnyFen(originalService) || !isCnyFen(originalExpense)) return null;
  const serviceFen = basis.active ? basis.active.serviceFen : 0;
  const expenseFen = basis.active ? basis.active.expenseFen : 0;
  if (!isCnyFen(serviceFen) || !isCnyFen(expenseFen)) return null;
  const amounts = { serviceFen: originalService - serviceFen + fee.serviceFen,
    expenseFen: originalExpense - expenseFen + fee.expenseFen };
  const originalTotal = originalService + originalExpense;
  return { ...basis, terms, source, binding, facts, decision, old, next, amounts, feeId, tradeId, originalTotal };
}

export async function finishOrdinaryDecision<T>(p: OrdinaryReads<T>, tx: T, scope: NonNullable<Awaited<ReturnType<typeof ordinaryScope>>>,
  updated: Row, approved: boolean, now: number, options?: { expired?: true; settlement?: Row }) {
  const storage = p.proposal.ordinary;
  const { active, baseFeeVersionId, baseVersion, settlement, amounts, facts, decision, old, next, feeId, tradeId } = scope;
  const replacement = approved && baseVersion !== null ? { version: baseVersion + 1, state: 'superseded' } : {};
  const revoked = approved ? old : next;
  const reason = approved ? '费用替换' : options?.expired ? '费用超时' : '费用拒绝';
  const clear = { tradeVersion: updated.version, termsId: updated.termsId, pendingFeeId: null, pendingChangeId: null, counterpartVersion: null,
    ...(scope.orderDigest ? { otherStagesFen: approved ? amounts.serviceFen + amounts.expenseFen
      : scope.originalTotal } : {}) };
  if (scope.orderDigest && (!id(scope.stage._id) || !positive(scope.stage.version)
    || !sameSnapshot(scope.stage, await p.readStage(tx, scope.stage._id),
      approved ? { activeVersionId: feeId, version: scope.stage.version + 1, updatedAt: now } : {}))) {
    throw new Error('FEE_STAGE_UNCONFIRMED');
  }
  if (!storage || (approved && baseFeeVersionId && await storage.updateFee(tx, baseFeeVersionId, replacement) !== 1)) throw new Error('FEE_DECISION_UNCONFIRMED');
  for (const { id, version } of revoked?.grants ?? []) {
    if (await storage.updateGrant(tx, id, { version: version + 1, state: '撤销', revokedAt: now, reason }) !== 1) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
  }
  if (await storage.updateScope(tx, tradeId, clear) !== 1 || await storage.updateFacts(tx, feeId, { decideAllowed: false }) !== 1
    || !sameSnapshot(facts, await p.proposal.readFacts(tx, tradeId), clear)
    || !sameSnapshot(decision, await p.readDecisionFacts(tx, tradeId, feeId), { decideAllowed: false })
    || (active && (!baseFeeVersionId || !sameSnapshot(active, await p.readFee(tx, baseFeeVersionId), replacement)))
    || !sameSnapshot(settlement, await p.readSettlement(tx, tradeId),
      { ...(approved ? { ...amounts, termsId: updated.termsId } : {}), ...options?.settlement })
    || !id(scope.terms._id) || !sameSnapshot(scope.terms, await p.readTerms(tx, scope.terms._id))
    || !id(scope.source._id) || !sameSnapshot(scope.source, await p.readReceipt(tx, scope.source._id))
    || (scope.binding && (!id(scope.binding._id) || !sameSnapshot(scope.binding, await p.readReceipt(tx, scope.binding._id))))) {
    throw new Error('FEE_DECISION_UNCONFIRMED');
  }
  if (revoked) await verifyOrdinaryProofs(p, tx, revoked, now, reason);
  const retained = approved ? next : old;
  if (retained) await verifyOrdinaryProofs(p, tx, retained);
}

async function withdrawLinked<T>(p: Ports<T>, tx: T, trade: Row, proposal: Row, actor: string, reviewer: string,
  isChange: boolean, now: number) {
  const scope = await linkedScope(p, tx, trade, proposal, actor, reviewer, isChange, now);
  if (!scope || !id(trade._id) || !positive(trade.version)) return null;
  const tradeId = trade._id;
  const { ports, change, fee, changeId, feeId, grants, decision, first, binding, facts, terms, agreement } = scope;
  const { stage, active, settlement } = agreement;
  const revoke = grants.filter(({ grant }) => grant.state === '生效').map(({ id, version }) => ({ id, version }));
  const tradeVersion = trade.version + 1;
  const changeVersion = change.version + 1;
  const feeVersion = fee.version + 1;
  const restore = 'ordinary' in scope && scope.ordinary?.orderDigest ? { otherStagesFen: scope.ordinary.originalTotal } : {};
  await claimAccountWriteControl(tx, actor, p);
  await claimAccountWriteControl(tx, reviewer, p);
  if (await ports.withdraw(tx, { tradeId, tradeVersion: trade.version, changeId, changeVersion: change.version,
    feeId, feeVersion: fee.version, actor, at: now, revoke }) !== 1
    || !sameSnapshot(change, await p.readChange(tx, changeId), { version: changeVersion, state: 'withdrawn', withdrawnAt: now })
    || !sameSnapshot(fee, await p.readFee(tx, feeId), { version: feeVersion, state: 'withdrawn', withdrawnAt: now })
    || !sameSnapshot(trade, await p.readTrade(tx, tradeId), { version: tradeVersion, pendingFeeId: null })
    || (restore.otherStagesFen !== undefined && await p.proposal.ordinary?.updateScope(tx, tradeId, restore) !== 1)
    || !sameSnapshot(facts, await p.proposal.readFacts(tx, tradeId), { tradeVersion, pendingChangeId: null, pendingFeeId: null, counterpartVersion: null, ...restore })
    || !sameSnapshot(decision, await p.readDecisionFacts(tx, tradeId, feeId), { decideAllowed: false })
    || !id(terms._id) || !sameSnapshot(terms, await p.readTerms(tx, terms._id))
    || !id(stage._id) || !sameSnapshot(stage, await p.readStage(tx, stage._id))
    || (active !== null && (!row(active) || !id(active._id) || !sameSnapshot(active, await p.readFee(tx, active._id))))
    || !row(settlement) || !sameSnapshot(settlement, await p.readSettlement(tx, tradeId))
    || !id(first._id) || !sameSnapshot(first, await p.readReceipt(tx, first._id))
    || !id(binding._id) || !sameSnapshot(binding, await p.readReceipt(tx, binding._id))) {
    throw new Error('PROPOSAL_WITHDRAW_UNCONFIRMED');
  }
  if ('ordinary' in scope && scope.ordinary) {
    if (scope.ordinary.old) await verifyOrdinaryProofs(p, tx, scope.ordinary.old);
    await verifyOrdinaryProofs(p, tx, scope.ordinary.next, now);
  } else if ('proof' in scope && scope.proof) await verifyGrants(ports, tx, feeId, { proof: scope.proof, grants }, now);
  return { changeId, feeId, changeVersion, feeVersion, demandId: trade.objectId, round: trade.round };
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
      const linked = isChange ? proposal.feeVersionId != null : proposal.linkedChangeId != null;
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, proposalId]), operation: 'public.' + operation, operationKey: key }, p.sha256);
      if (!claim.ok) return reject('INVALID_FIELD');
      const digest = command && p.sha256(JSON.stringify([command.expectedVersion]));
      const prior = await p.readReceipt(tx, claim.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== claim.documentId || prior.operation !== operation || prior.accountId !== actor
          || prior.objectId !== proposalId || prior.tradeId !== tradeId || !id(prior.requestId) || !positive(prior.withdrawnAt)
          || !positive(prior.tradeVersion) || trade.version < prior.tradeVersion
          || proposal.state !== 'withdrawn' || !positive(proposal.version) || proposal.withdrawnAt !== prior.withdrawnAt
          || (linked ? !await linkedRecovery(p, tx, prior, trade, actor, reviewer)
            : proposal.version !== 2 || prior.changeId !== undefined || prior.feeId !== undefined
              || prior.changeVersion !== undefined || prior.feeVersion !== undefined || proposal.expectedFeeVersion != null)
          || prior.digest !== p.sha256(JSON.stringify([proposal.version - 1]))
          || !sameSnapshot(withdrawalValue(isChange, proposal.version, prior.tradeVersion), prior.value)) return reject('RESULT_NOT_VISIBLE');
        if (command && prior.digest !== digest) return reject('OPERATION_KEY_CONFLICT');
        const value = withdrawalValue(isChange, proposal.version, prior.tradeVersion);
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
      }
      if (!command) return { status: 'unknown', requestId } as const;
      if (proposal.version !== command.expectedVersion || !digest || !/^[a-f0-9]{64}$/.test(digest)) return reject(closed);
      const now = p.nowMilliseconds();
      if (trade.state !== 'active' || trade.version >= Number.MAX_SAFE_INTEGER || !positive(now) || !positive(trade.dueAt)
        || now > trade.dueAt || !positive(trade.confirmedAt) || now < trade.confirmedAt || !id(trade.objectId) || !positive(trade.round)
        || trade.pendingCancelId != null || trade.pendingExtensionId != null || trade.openObjectionId != null || trade.feeObjectionId != null) return reject(closed);
      const tradeVersion = trade.version + 1;
      const version = command.expectedVersion + 1;
      let pair;
      if (linked) {
        pair = await withdrawLinked(p, tx, trade, proposal, actor, reviewer, isChange, now);
        if (!pair) return reject(closed);
      } else {
        if (!p.proposal.withdrawFirst) return reject(closed);
        const scope = await withdrawalScope(p, tx, trade, proposal, actor, reviewer, isChange, now);
        if (!scope) return reject(closed);
        const evidence = 'evidence' in scope ? scope.evidence : null;
        const revoke = evidence?.grants.map(({ id, version }) => ({ id, version }));
        const restore = 'ordinary' in scope && scope.ordinary?.orderDigest ? { otherStagesFen: scope.ordinary.originalTotal } : {};
        await claimAccountWriteControl(tx, actor, p);
        await claimAccountWriteControl(tx, reviewer, p);
        if (await p.proposal.withdrawFirst(tx, { operation, proposalId, proposalVersion: command.expectedVersion,
          tradeId, tradeVersion: trade.version, actor, at: now, ...(revoke ? { revoke } : {}) }) !== 1
          || !sameSnapshot(proposal, await readProposal(tx, proposalId), { state: 'withdrawn', version, withdrawnAt: now })
          || !sameSnapshot(trade, await p.readTrade(tx, tradeId), { version: tradeVersion, pendingFeeId: null })
          || (restore.otherStagesFen !== undefined && await p.proposal.ordinary?.updateScope(tx, tradeId, restore) !== 1)
          || !sameSnapshot(scope.facts, await p.proposal.readFacts(tx, tradeId), { tradeVersion, pendingFeeId: null, pendingChangeId: null, counterpartVersion: null, ...restore })
          || !id(scope.terms._id) || !sameSnapshot(scope.terms, await p.readTerms(tx, scope.terms._id))
          || !id(scope.source._id) || !sameSnapshot(scope.source, await p.readReceipt(tx, scope.source._id))
          || ('stage' in scope && (!id(scope.stage._id) || !sameSnapshot(scope.stage, await p.readStage(tx, scope.stage._id))
            || (row(scope.active) && (!id(scope.active._id) || !sameSnapshot(scope.active, await p.readFee(tx, scope.active._id))))
            || JSON.stringify(scope.settlement) !== JSON.stringify(await p.readSettlement(tx, tradeId))))) {
          throw new Error('PROPOSAL_WITHDRAW_UNCONFIRMED');
        }
        if ('ordinary' in scope && scope.ordinary) {
          const { decision, old, next } = scope.ordinary;
          if (await p.proposal.ordinary?.updateFacts(tx, proposalId, { decideAllowed: false }) !== 1
            || !sameSnapshot(decision, await p.readDecisionFacts(tx, tradeId, proposalId), { decideAllowed: false })) {
            throw new Error('PROPOSAL_WITHDRAW_UNCONFIRMED');
          }
          if (old) await verifyOrdinaryProofs(p, tx, old);
          await verifyOrdinaryProofs(p, tx, next, now);
        } else if (evidence) await verifyGrants(p.proposal.linkedWithdrawal, tx, proposalId, evidence, now);
      }
      const value = withdrawalValue(isChange, version, tradeVersion);
      const receiptId = claim.documentId;
      const receipt = { _id: receiptId, accountId: actor, objectId: proposalId, tradeId, operation,
        requestId, digest, tradeVersion, withdrawnAt: now, value, ...pair };
      await p.createReceipt(tx, receiptId, receipt);
      if ((pair || (!isChange && p.proposal.ordinary)) && !sameSnapshot(receipt, await p.readReceipt(tx, receiptId))) {
        throw new Error('PROPOSAL_WITHDRAW_UNCONFIRMED');
      }
      await p.notify(tx, { operation, ...(pair ? { linkedWithdrawal: true } : {}), tradeId, objectId: trade.objectId, round: trade.round, receiptId, proposalId,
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
          if (!value || (operation === 'fee.propose' && (!row(current) || !await verifiedStageReceipt(p, tx, prior, current)))) {
            return reject('RESULT_NOT_VISIBLE');
          }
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
          || !isCnyFen(prior.serviceFen) || !isCnyFen(prior.expenseFen)
          || !await verifiedStageReceipt(p, tx, prior, fee)) return reject('RESULT_NOT_VISIBLE');
        const value = operation === 'trade.proposeChange' ? { changeId: prior.changeId, version: prior.changeVersion, state: '待确认' }
          : { stageId: prior.stageId, feeVersionId: prior.feeId, version: prior.feeVersion, serviceFen: prior.serviceFen, expenseFen: prior.expenseFen };
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return proposal ? original : { status: 'succeeded', requestId, value: { original } } as const;
      }
      if (!proposal) return { status: 'unknown', requestId } as const;
      const now = p.nowMilliseconds();
      if (!digest || !/^[a-f0-9]{64}$/.test(digest) || trade.version !== proposal.expectedVersion
        || !positive(now) || !positive(trade.dueAt) || !positive(trade.confirmedAt) || now < trade.confirmedAt
        || !id(trade.objectId) || !positive(trade.round)) return reject('TERMS_STALE');
      const supplement = trade.state === 'ended' && p.supplement
        ? supplementEligibility(trade, await p.readSettlement(tx, tradeId), now) : null;
      if (trade.state !== 'active' || now > trade.dueAt) {
        if (!p.supplement || !supplement || proposal.operation !== 'fee.propose' || proposal.linkedChangeId
          || hasRepairSupplementAdmission(trade) || await p.supplement.readCommission(tx, tradeId) !== null
          || (supplement.until === null ? proposal.baseFeeVersionId !== undefined
            : now > supplement.until || !id(supplement.settlement.supplementActiveFeeId)
              || proposal.baseFeeVersionId !== supplement.settlement.supplementActiveFeeId)) return reject('TERMS_STALE');
      }
      const terms = await currentTerms(p, tx, trade);
      const facts = await p.proposal.readFacts(tx, tradeId);
      if (!terms || !currentScope(facts, trade, actor, reviewer)) return reject('PROPOSAL_FACTS_UNCONFIRMED');
      const isChange = proposal.operation === 'trade.proposeChange';
      if (!isChange && hasProofs(proposal.items) && !p.bindProof) return reject('PROPOSAL_STALE');
      if (isChange ? !proposal.linkedFeeVersionId : !proposal.linkedChangeId) {
        const value = await createFirst(p, tx, proposal, trade, terms, facts, actor, reviewer, now, claim.documentId, digest, supplement ? supplement.until ?? 0 : undefined);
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
        || (facts.stageIds === undefined && !isCnyFen(facts.otherStagesFen + serviceFen + expenseFen))) return reject('PROPOSAL_STALE');
      const stage = await p.readStage(tx, stageId);
      const plan = isChange ? null : await prepareStage(p, tx, trade, facts, proposal, stage, stageId, now);
      if (isChange ? !row(stage) || !await validStage(p, tx, stage, stageId, tradeId) : !plan) return reject('PROPOSAL_STALE');
      const items = isChange ? opposite.items : proposal.items;
      const withProofs = hasProofs(items);
      const ordinary = isChange && p.proposal.ordinary ? await ordinaryScope(p, tx, trade, opposite, now) : null;
      if (isChange && p.proposal.ordinary && !ordinary) return reject('PROPOSAL_STALE');
      const basis = plan?.basis;
      const source = basis ? await proposalSource(p, tx, changeId, true, trade, actor, now) : null;
      if (!isChange && p.proposal.ordinary && (!basis || !source || !id(source.digest))) return reject('PROPOSAL_STALE');
      await claimAccountWriteControl(tx, actor, p);
      await claimAccountWriteControl(tx, reviewer, p);
      const standalone = isChange && withProofs ? await standaloneProofs(p, tx, trade, opposite, now, facts) : null;
      if (isChange && withProofs && !standalone) throw new RepairProofRejected();
      if (isChange && !withProofs && p.bindProof) {
        const source = await proposalSource(p, tx, feeId, false, trade, actor, now);
        if (!source || source.proofDigest !== undefined) throw new RepairProofRejected();
      }
      if (withProofs && !await p.bindProof?.(tx, trade, actor, reviewer, feeId, items, !isChange)) {
        throw new RepairProofRejected();
      }
      if (plan) await writeStageScope(p, tx, tradeId, plan, facts);
      if (await p.proposal.bind(tx, { proposal, actor, reviewer, at: now, baseTermsId: trade.termsId,
        previousVersion: opposite.version, changeId, feeId, stageId }) !== 1) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      const updated = await p.readTrade(tx, tradeId);
      const change = await p.readChange(tx, changeId);
      const fee = await p.readFee(tx, feeId);
      const updatedStage = await p.readStage(tx, stageId);
      const changeVersion = isChange ? 1 : opposite.version + 1;
      const feeVersion = isChange ? opposite.version + 1 : 1;
      const linked = { kind: 'linked-content', tradeVersion: trade.version + 1, feeVersion, linkedChangeId: changeId,
        linkedChangeVersion: changeVersion, contentDigest: p.sha256(JSON.stringify(content)) };
      if (basis && source && id(source.digest) && row(fee)) {
        const created = { ...decisionBase(p, { ...trade, version: trade.version + 1 }, terms, basis, feeId, fee, digest, basis.otherStagesFen),
          ...linked, bindingDigest: source.digest };
        if (await p.proposal.ordinary?.createFacts(tx, created) !== 1
          || !sameSnapshot(created, await p.readDecisionFacts(tx, tradeId, feeId))) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      }
      if (ordinary) {
        const patch = { ...linked, bindingDigest: digest };
        if (await p.proposal.ordinary?.updateFacts(tx, feeId, patch) !== 1
          || !sameSnapshot(ordinary.decision, await p.readDecisionFacts(tx, tradeId, feeId), patch)
          || !sameSnapshot(ordinary.facts, await p.proposal.readFacts(tx, tradeId),
            { tradeVersion: trade.version + 1, pendingChangeId: changeId, counterpartVersion: null })
          || (ordinary.active && (!ordinary.baseFeeVersionId || !sameSnapshot(ordinary.active, await p.readFee(tx, ordinary.baseFeeVersionId))))
          || !sameSnapshot(ordinary.settlement, await p.readSettlement(tx, tradeId))
          || !id(ordinary.source._id) || !sameSnapshot(ordinary.source, await p.readReceipt(tx, ordinary.source._id))) {
          throw new Error('PROPOSAL_BIND_UNCONFIRMED');
        }
        if (ordinary.old) await verifyOrdinaryProofs(p, tx, ordinary.old);
        await verifyOrdinaryProofs(p, tx, ordinary.next);
      }
      const decision = await p.readDecisionFacts(tx, tradeId, feeId);
      if (!row(updated) || updated._id !== tradeId || updated.version !== trade.version + 1 || updated.pendingFeeId !== feeId
        || updated.termsId !== trade.termsId || updated.dueAt !== trade.dueAt || updated.state !== trade.state
        || updated.objectId !== trade.objectId || updated.round !== trade.round || updated.contactAccessVersion !== trade.contactAccessVersion
        || updated.publisherAccountId !== trade.publisherAccountId || updated.applicantAccountId !== trade.applicantAccountId
        || !pending(change, changeId, tradeId, actor, reviewer, now) || change.version !== changeVersion
        || !matchesChange(change, trade.termsId, content) || change.feeVersionId !== feeId || change.expectedFeeVersion !== feeVersion
        || !pending(fee, feeId, tradeId, actor, reviewer, now) || fee.version !== feeVersion || fee.linkedChangeId !== changeId
        || fee.stageId !== stageId || fee.serviceFen !== serviceFen || fee.expenseFen !== expenseFen
        || (withProofs && (!positive(fee.revision) || (isChange && fee.revision !== opposite.revision)))
        || (isChange ? fee.expiresAt !== opposite.expiresAt || fee.name !== opposite.name || fee.willingToAdvance !== opposite.willingToAdvance
          || fee.advanceLimitFen !== opposite.advanceLimitFen || JSON.stringify(fee.items) !== JSON.stringify(opposite.items)
          : change.receivedAt !== opposite.receivedAt || change.expiresAt !== opposite.expiresAt || !matchesFee(fee, proposal))
        || !row(updatedStage) || updatedStage._id !== stageId || updatedStage.tradeId !== tradeId
        || (plan ? !matchesStage(plan, updatedStage, fee) : !row(stage) || !sameSnapshot(stage, updatedStage))
        || !row(decision) || decision.tradeId !== tradeId || decision.tradeVersion !== updated.version || decision.termsId !== trade.termsId
        || decision.kind !== 'linked-content' || decision.complete !== true || decision.feeId !== feeId || decision.feeVersion !== feeVersion
        || decision.linkedChangeId !== changeId || decision.linkedChangeVersion !== changeVersion) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      if (standalone) await verifyGrants(p.proposal.linkedWithdrawal, tx, feeId, standalone.evidence);
      await recordProposal(p, tx, proposal, trade, actor, reviewer, now, claim.documentId, digest,
        isChange ? changeId : feeId, isChange ? changeVersion : feeVersion,
        { changeId, changeVersion, feeId, feeVersion, stageId, serviceFen, expenseFen, ...stageReceipt(updatedStage, fee),
          ...(!isChange && withProofs ? { proofDigest: p.sha256(JSON.stringify(items)) } : {}) });
      if (p.proposal.ordinary && !await ordinaryScope(p, tx, updated, fee, now)) throw new Error('PROPOSAL_BIND_UNCONFIRMED');
      const value = isChange ? { changeId, version: changeVersion, state: '待确认' }
        : { stageId, feeVersionId: feeId, version: feeVersion, serviceFen, expenseFen };
      return { status: 'succeeded', requestId, value } as const;
    });
  };
}
