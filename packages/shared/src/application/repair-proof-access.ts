import { parseRepairFileAccessQuery, repairProofMaxBytes } from '../contracts/repair-public-command';
import type { RepairFeePorts } from './repair-fee';
import { matchesUploadedProofs, ordinaryScope, proofGrants, standaloneProofs, type LinkedProposalPorts } from './repair-linked-proposal';
import type { IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { contactVersion, selectedRepairTrade, type ContactReadPorts } from './repair-trade-contact';

type Row = Record<string, unknown>;
type Target = { fileId: string; feeId: string };
export interface RepairProofFiles<T> {
  readonly digestBytes?: (bytes: Uint8Array) => string;
  /** Metadata joined to the original fee item and trade round by the trusted repository. */
  readonly readFile: (tx: T, fileId: string) => Promise<unknown>;
  readonly readPrivateFile: (storageRef: string, maxBytes: number) => Promise<Uint8Array | null>;
}
interface Ports<T> extends ContactReadPorts<T>, Pick<RepairFeePorts<T>, 'readFee' | 'readStage' | 'readDecisionFacts' | 'readSettlement'> {
  readonly files: RepairProofFiles<T>;
  readonly grants: NonNullable<LinkedProposalPorts<T>['linkedWithdrawal']>;
  readonly proposal: LinkedProposalPorts<T>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly readChange: (tx: T, id: string) => Promise<unknown>;
  readonly ticketLifetimeMs: number;
  readonly sign: (message: string) => string;
  readonly verify: (message: string, signature: string) => boolean;
}
function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function deadline(value: unknown) { return value === undefined ? Infinity : positive(value) ? value : 0; }

function includesProof(items: unknown, fileId: string) {
  if (!Array.isArray(items) || items.length > 20) return false;
  let matches = 0;
  for (const [index, item] of items.entries()) {
    if (!row(item) || item.lineNo !== index + 1) return false;
    if (item.proofIds === undefined) continue;
    if (item.kind !== '实际支出' || !Array.isArray(item.proofIds) || item.proofIds.length > 3
      || !item.proofIds.every(id) || new Set(item.proofIds).size !== item.proofIds.length) return false;
    if (item.proofIds.includes(fileId)) matches++;
  }
  return matches === 1;
}

export function createRepairProofAccess<T>(p: Ports<T>) {
  async function authorize(tx: T, account: string, target: Target) {
    const { fileId, feeId } = target;
    const fee = await p.readFee(tx, feeId);
    if (!row(fee) || fee._id !== feeId || !id(fee.tradeId) || !id(fee.stageId) || !positive(fee.version)
      || !positive(fee.revision) || !includesProof(fee.items, fileId)) return null;
    const current = await selectedRepairTrade(p, tx, fee.tradeId, account);
    if (!current) return null;
    const { trade, publisher, applicant } = current;
    if (!positive(trade.confirmedAt) || !positive(trade.dueAt) || trade.dueAt <= trade.confirmedAt
      || (fee.round !== undefined && fee.round !== trade.round) || fee.withdrawnAt != null
      || !((fee.authorId === publisher && fee.approverId === applicant)
        || (fee.authorId === applicant && fee.approverId === publisher))) return null;
    const stage = await p.readStage(tx, fee.stageId);
    if (!row(stage) || stage._id !== fee.stageId || stage.tradeId !== fee.tradeId) return null;
    const standalone = fee.state === 'pending' && fee.linkedChangeId == null;
    if (fee.state === 'effective') {
      if (stage.activeVersionId !== feeId) return null;
    } else if (standalone) {
      if (stage.activeVersionId === feeId) return null;
    } else if (fee.state === 'pending') {
      if (trade.pendingFeeId !== feeId || !id(fee.linkedChangeId)) return null;
      const change = await p.readChange(tx, fee.linkedChangeId);
      const facts = await p.readDecisionFacts(tx, fee.tradeId, feeId);
      if (!row(change) || change._id !== fee.linkedChangeId || change.tradeId !== fee.tradeId
        || change.kind !== 'content' || change.state !== 'pending' || change.feeVersionId !== feeId
        || change.expectedFeeVersion !== fee.version || change.authorId !== fee.authorId
        || change.reviewerId !== fee.approverId || change.baseTermsId !== trade.termsId
        || !positive(change.version) || !row(facts) || facts.complete !== true || facts.decideAllowed !== true
        || facts.kind !== 'linked-content' || facts.tradeId !== fee.tradeId || facts.tradeVersion !== trade.version
        || facts.termsId !== trade.termsId || facts.feeId !== feeId || facts.feeVersion !== fee.version
        || facts.linkedChangeId !== change._id || facts.linkedChangeVersion !== change.version) return null;
    } else return null;

    const managed = fee.state === 'pending' && p.proposal.ordinary;
    const ordinary = managed ? await ordinaryScope({ ...p, readFile: p.files.readFile }, tx, trade, fee, p.nowMilliseconds()) : null;
    const evidence = managed ? ordinary?.next : standalone ? (await standaloneProofs(p, tx, trade, fee, p.nowMilliseconds()))?.evidence
      : await proofGrants(p.grants, tx, trade, feeId, publisher, applicant);
    if (!evidence || !('proof' in evidence) || !evidence.proof) return null;
    const active = evidence.grants.filter(({ grant }) => grant.state === '生效' && grant.viewerId === account
      && (grant.proofId === undefined || grant.proofId === fileId));
    if (active.length !== 1) return null;
    const { grant } = active[0];
    const subject = account === publisher ? applicant : publisher;
    const viewerVersion = contactVersion(await p.readContactVersion(tx, account), account);
    const subjectVersion = contactVersion(await p.readContactVersion(tx, subject), subject);
    if (!viewerVersion || !subjectVersion || grant.contactVersion !== subjectVersion || grant.requestId != null) return null;
    const file = await p.files.readFile(tx, fileId);
    if (!row(file) || file._id !== fileId || !positive(file.version) || !id(file.storageRef)
      || file.tradeId !== fee.tradeId || file.round !== trade.round || file.feeVersionId !== feeId
      || (file.ownerId !== publisher && file.ownerId !== applicant) || file.purpose !== '交易凭据'
      || file.visibility !== '按对象授权' || file.state !== '可用' || file.safetyState !== '通过' || file.deletedAt != null
      || (file.mime !== 'image/jpeg' && file.mime !== 'image/png') || !positive(file.sizeBytes) || file.sizeBytes > repairProofMaxBytes) return null;
    if (file.contentDigest !== undefined || evidence.proof.fileIds !== undefined || file.storageRef === 'private/' + fileId) {
      if (!id(file.contentDigest) || !/^[a-f0-9]{64}$/.test(file.contentDigest) || !p.files.digestBytes
        || file.ownerId !== fee.authorId || file.storageRef !== 'private/' + fileId || file.version !== 4
        || !matchesUploadedProofs(fee, { proof: evidence.proof, grants: evidence.grants })) return null;
    }
    const now = p.nowMilliseconds();
    const until = Math.min(trade.dueAt + 1, deadline(fee.expiresAt), deadline(file.expiresAt), deadline(grant.expiresAt));
    if (!positive(now) || !positive(grant.grantedAt) || grant.grantedAt < trade.confirmedAt
      || grant.grantedAt > now || now >= until) return null;
    const scope = JSON.stringify([account, viewerVersion, subject, subjectVersion, fee.tradeId, trade.round,
      fee.stageId, feeId, fee.version, fee.revision, grant._id, grant.version, grant.grantedAt,
      fileId, file.version, file.ownerId, file.storageRef, file.mime, file.sizeBytes, file.contentDigest]);
    return { scope, now, until, storageRef: file.storageRef, sizeBytes: file.sizeBytes, tradeId: fee.tradeId,
      version: fee.version, revision: fee.revision, contentDigest: file.contentDigest };
  }

  async function current(target: Target) {
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      return account ? authorize(tx, account, target) : null;
    });
  }

  return {
    async mayReadProof(tx: T, account: string, tradeId: string, feeId: string, fileId: string, version: number, revision: number) {
      const access = await authorize(tx, account, { feeId, fileId });
      return access?.tradeId === tradeId && access.version === version && access.revision === revision;
    },
    async issue(input: unknown) {
      const query = parseRepairFileAccessQuery(input);
      if (!query) return null;
      const access = await current(query);
      if (!access) return null;
      const expiresAt = Math.min(access.now + p.ticketLifetimeMs, access.until);
      if (!positive(expiresAt) || p.nowMilliseconds() >= expiresAt) return null;
      const prefix = access.now + '.' + expiresAt;
      return { accessTicket: prefix + '.' + p.sign(prefix + '.' + access.scope), expiresAt };
    },
    async read(input: unknown) {
      if (!row(input) || Object.keys(input).length !== 3 || !id(input.fileId) || !id(input.feeVersionId)
        || !id(input.accessTicket) || !/^\d{1,16}\.\d{1,16}\.[a-f0-9]{64}$/.test(input.accessTicket)) return null;
      const target = { fileId: input.fileId, feeId: input.feeVersionId };
      const [issued, expiry, signature] = input.accessTicket.split('.');
      const issuedAt = Number(issued);
      const expiresAt = Number(expiry);
      const prefix = issued + '.' + expiry;
      async function verify() {
        const access = await current(target);
        const now = p.nowMilliseconds();
        return access && positive(issuedAt) && positive(expiresAt) && issuedAt <= now && now < expiresAt
          && expiresAt <= access.until && expiresAt - issuedAt <= p.ticketLifetimeMs
          && p.verify(prefix + '.' + access.scope, signature) ? access : null;
      }
      const access = await verify();
      if (!access) return null;
      const bytes = await p.files.readPrivateFile(access.storageRef, access.sizeBytes);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== access.sizeBytes) return null;
      if (access.contentDigest !== undefined && p.files.digestBytes?.(bytes) !== access.contentDigest) return null;
      // Storage may overlap withdrawal, expiry, a binding change or a file replacement.
      return (await verify())?.scope === access.scope ? bytes : null;
    },
  };
}
