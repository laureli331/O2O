import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { parseRepairFileCommand, repairProofMaxBytes } from '../contracts/repair-public-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { contactVersion, selectedRepairTrade, type ContactReadPorts } from './repair-trade-contact';
import { proofGrants, type LinkedProposalPorts } from './repair-linked-proposal';

type Row = Record<string, unknown>;
export interface RepairProofUpload<T> {
  readonly readFile: (tx: T, id: string) => Promise<unknown>;
  readonly createFile: (tx: T, file: object) => Promise<unknown>;
  readonly updateFile: (tx: T, id: string, version: number, patch: object) => Promise<unknown>;
  readonly createGrant: (tx: T, grant: object) => Promise<unknown>;
  readonly createScope: (tx: T, scope: object) => Promise<unknown>;
  readonly enqueueCheck: (tx: T, task: object) => Promise<unknown>;
  readonly readCheck: (tx: T, id: string) => Promise<unknown>;
  /** Private, immutable, create-only storage. A repeated put must never replace an object. */
  readonly putPrivate: (ref: string, bytes: Uint8Array) => Promise<unknown>;
  readonly readPrivateFile: (ref: string, maxBytes: number) => Promise<Uint8Array | null>;
  readonly inspect: (bytes: Uint8Array) => Promise<unknown>;
  readonly digestBytes: (bytes: Uint8Array) => string;
}
interface Ports<T> extends ContactReadPorts<T>, AccountWriteControlStore<T> {
  readonly grants: NonNullable<LinkedProposalPorts<T>['linkedWithdrawal']>;
  readonly files: RepairProofUpload<T>;
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, value: object) => Promise<void>;
  readonly sign: (message: string) => string;
  readonly verify: (message: string, signature: string) => boolean;
}
function row(value: unknown): value is Row { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function id(value: unknown): value is string { return typeof value === 'string' && !!value && value.trim() === value; }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function digest(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }
function matches(actual: unknown, expected: object) {
  return row(actual) && Object.entries(expected).every(([key, value]) => actual[key] === value);
}
function check(ok: boolean) {
  if (!ok) throw new Error('REPAIR_PROOF_WRITE_UNCONFIRMED');
}
function task(file: Row) {
  return { _id: file._id, operation: 'job.checkMedia', fileId: file._id, version: 2, contentDigest: file.contentDigest };
}
function reserved(file: Row) {
  return file.version === 1 && file.state === '待检' && file.safetyState === '未送检'
    && file.visibility === '私有' && file.contentDigest === undefined && file.feeVersionId === undefined;
}
function ticketScope(file: Row) {
  return JSON.stringify(['upload', file._id, file.ownerId, file.tradeId, file.round, file.storageRef, file.mime, file.sizeBytes]);
}
async function update<T>(p: RepairProofUpload<T>, tx: T, file: Row, patch: object) {
  if (!id(file._id) || !positive(file.version)) throw new Error('INVALID_PROOF');
  check(await p.updateFile(tx, file._id, file.version, patch) === 1);
  check(matches(await p.readFile(tx, file._id), { ...file, ...patch }));
}

export function createRepairProofUpload<T>(p: Ports<T>) {
  const files = p.files;
  async function scope(tx: T, actor: string, tradeId: string, endedBinding = false) {
    const current = await selectedRepairTrade(p, tx, tradeId, actor, endedBinding);
    const now = p.nowMilliseconds();
    if (!current || !positive(now) || !positive(current.trade.confirmedAt) || !positive(current.trade.dueAt)
      || current.trade.confirmedAt > now || (!endedBinding && current.trade.dueAt < now) || current.trade.dueAt <= current.trade.confirmedAt
      || !contactVersion(await p.readContactVersion(tx, current.publisher), current.publisher)
      || !contactVersion(await p.readContactVersion(tx, current.applicant), current.applicant)) return null;
    return { ...current, now, dueAt: current.trade.dueAt };
  }

  async function currentFile(tx: T, fileId: string, actor?: string, endedBinding = false) {
    const file = await files.readFile(tx, fileId);
    if (!row(file) || file._id !== fileId || !id(file.tradeId) || !id(file.ownerId) || (actor && file.ownerId !== actor)
      || file.purpose !== '交易凭据' || file.storageRef !== 'private/' + fileId || file.deletedAt != null
      || (file.mime !== 'image/png' && file.mime !== 'image/jpeg') || !positive(file.sizeBytes) || file.sizeBytes > repairProofMaxBytes
      || (file.expiresAt !== undefined && (!positive(file.expiresAt) || file.expiresAt <= p.nowMilliseconds()))) return null;
    const selected = await scope(tx, file.ownerId, file.tradeId, endedBinding);
    if (!selected || selected.trade.round !== file.round) return null;
    return { ...selected, file, ref: file.storageRef, size: file.sizeBytes };
  }

  async function actual(ref: string, size: number, mime: unknown) {
    const bytes = await files.readPrivateFile(ref, size);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== size) return null;
    const contentDigest = files.digestBytes(bytes);
    const result = await files.inspect(bytes);
    if (!digest(contentDigest) || !row(result) || result.mime !== mime || result.contentDigest !== contentDigest) return null;
    return { result, contentDigest };
  }

  function issue(file: Row, now: number, dueAt: number) {
    const expiresAt = Math.min(now + 60_000, dueAt + 1, positive(file.expiresAt) ? file.expiresAt : Infinity);
    const prefix = now + '.' + expiresAt;
    return { fileId: file._id, version: 1, expiresAt, uploadTicket: prefix + '.' + p.sign(prefix + '.' + ticketScope(file)) };
  }

  async function execute(input: unknown, lookup: boolean) {
    const command = lookup ? null : parseRepairFileCommand(input);
    const query = lookup ? parseOperationResultQuery(input) : null;
    const envelope = command ?? query;
    if (!envelope || (query && query.payload.module !== 'file')) return null;
    const { requestId, objectId } = envelope;
    const operation = command?.operation ?? 'file.' + query?.payload.originalOperation;
    const operationKey = command?.operationKey ?? query?.payload.originalOperationKey;
    if (!operationKey || (operation !== 'file.prepare' && operation !== 'file.complete')) return null;
    const reject = (code: string) => ({ status: 'rejected', requestId, error: { category: 'business-rejected', requestId, code } } as const);
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      if (!actor) return reject('ACCESS_DENIED');
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, objectId]), operation: 'public.' + operation, operationKey }, p.sha256);
      if (!claim.ok) return reject('INVALID_FIELD');
      const key = claim.documentId;
      const hash = command && p.sha256(JSON.stringify({ ...command, requestId: undefined }));
      const prior = await p.readReceipt(tx, key);
      const fileId = operation === 'file.prepare' ? key + '_file' : objectId;
      const base = { _id: key, accountId: actor, operation, objectId, fileId };
      const completed = { fileId, version: 2, state: '待检', safetyState: '检测中' };
      if (prior !== null) {
        if (!row(prior) || !matches(prior, base) || !id(prior.requestId) || !digest(prior.digest)) return reject('RESULT_NOT_VISIBLE');
        if (command && prior.digest !== hash) return reject('OPERATION_KEY_CONFLICT');
        const current = await currentFile(tx, fileId, actor);
        if (!current || !matches(current.file, { tradeId: prior.tradeId, round: prior.round, mime: prior.mime, sizeBytes: prior.sizeBytes })) {
          return reject('RESULT_NOT_VISIBLE');
        }
        const { file, now, dueAt } = current;
        if (operation === 'file.prepare' ? !reserved(file) || prior.version !== 1
          : !matches(prior, completed) || !positive(file.version) || file.version < 2 || !digest(file.contentDigest)
            || !matches(await files.readCheck(tx, fileId), task(file))) return reject('RESULT_NOT_VISIBLE');
        const value = operation === 'file.prepare' ? issue(file, now, dueAt) : completed;
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
      }
      if (!command) return { status: 'unknown', requestId } as const;
      if (!digest(hash)) return reject('INVALID_FIELD');
      if (command.operation === 'file.prepare') {
        const current = await scope(tx, actor, command.tradeId);
        if (!current) return reject('ACCESS_DENIED');
        const { tradeId, mime, sizeBytes } = command;
        const fields = { tradeId, round: current.trade.round, mime, sizeBytes };
        const file = { _id: fileId, ownerId: actor, purpose: '交易凭据', storageRef: 'private/' + fileId, ...fields,
          version: 1, state: '待检', safetyState: '未送检', visibility: '私有', createdAt: current.now, updatedAt: current.now };
        await claimAccountWriteControl(tx, actor, p);
        check(await files.createFile(tx, file) === 1);
        const written = await files.readFile(tx, fileId);
        check(row(written) && matches(written, file) && reserved(written));
        await p.createReceipt(tx, key, { ...base, ...fields, requestId, digest: hash, version: 1 });
        return { status: 'succeeded', requestId, value: issue(file, current.now, current.dueAt) } as const;
      }
      const current = await currentFile(tx, fileId, actor);
      if (!current || !reserved(current.file) || command.expectedVersion !== 1) return reject('FILE_NOT_READY');
      const { file, ref, size, now } = current;
      const stored = await actual(ref, size, file.mime);
      if (!stored || stored.result.safetyState === '拒绝') return reject('FILE_NOT_READY');
      await claimAccountWriteControl(tx, actor, p);
      const patch = { version: 2, state: completed.state, safetyState: completed.safetyState, contentDigest: stored.contentDigest, updatedAt: now };
      await update(files, tx, file, patch);
      const job = task({ ...file, ...patch });
      check(await files.enqueueCheck(tx, job) === 1);
      check(matches(await files.readCheck(tx, fileId), job));
      await p.createReceipt(tx, key, { ...base, ...completed, requestId, digest: hash, tradeId: file.tradeId,
        round: file.round, mime: file.mime, sizeBytes: size });
      return { status: 'succeeded', requestId, value: completed } as const;
    });
  }

  async function upload(input: unknown) {
    if (!row(input) || Object.keys(input).length !== 3 || !id(input.fileId) || !id(input.uploadTicket)
      || !/^\d{1,16}\.\d{1,16}\.[a-f0-9]{64}$/.test(input.uploadTicket)
      || !(input.bytes instanceof Uint8Array) || input.bytes.byteLength > repairProofMaxBytes) return false;
    const { fileId, uploadTicket } = input;
    const bytes = new Uint8Array(input.bytes);
    const [issued, expiry, signature] = uploadTicket.split('.');
    const target = await p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      const current = actor && await currentFile(tx, fileId, actor);
      if (!current || !reserved(current.file) || current.size !== bytes.byteLength || Number(issued) > current.now
        || Number(expiry) <= current.now || !p.verify(issued + '.' + expiry + '.' + ticketScope(current.file), signature)) return null;
      return current.ref;
    });
    return !!target && p.nowMilliseconds() < Number(expiry) && await files.putPrivate(target, bytes) === 1;
  }

  async function checkMedia(fileId: string) {
    return p.runAtomic(async tx => {
      const current = await currentFile(tx, fileId);
      if (!current) return false;
      const { file, ref, size, now } = current;
      if (file.version !== 2 || file.state !== '待检' || file.safetyState !== '检测中' || file.visibility !== '私有'
        || file.feeVersionId !== undefined || !matches(await files.readCheck(tx, fileId), task(file))) return false;
      const stored = await actual(ref, size, file.mime);
      if (!stored || stored.contentDigest !== file.contentDigest || stored.result.safetyState !== '通过') return false;
      await claimAccountWriteControl(tx, current.publisher, p);
      await claimAccountWriteControl(tx, current.applicant, p);
      await update(files, tx, file, { version: 3, state: '可用', safetyState: '通过', updatedAt: now });
      return true;
    });
  }

  async function bind(tx: T, trade: Row, actor: string, reviewer: string, feeId: string, items: unknown, firstFee: boolean, endedBinding = false) {
    if (!id(trade._id) || !Array.isArray(items) || !items.length || items.length > 20) return false;
    const ids = new Set<string>();
    for (const item of items) {
      if (!row(item)) return false;
      if (item.proofIds === undefined) continue;
      if (item.kind !== '实际支出' || !Array.isArray(item.proofIds) || item.proofIds.length > 3) return false;
      for (const proof of item.proofIds) {
        if (!id(proof) || ids.has(proof)) return false;
        ids.add(proof);
      }
    }
    if (!ids.size) return true;
    const current = await scope(tx, actor, trade._id, endedBinding);
    if (!current || current.trade.version !== trade.version || current.trade.round !== trade.round
      || (current.publisher === actor ? current.applicant : current.publisher) !== reviewer
      || (firstFee && await p.grants.readProofScope(tx, feeId) !== null)) return false;
    const rows = [];
    for (const fileId of ids) {
      const target = await currentFile(tx, fileId, actor, endedBinding);
      if (!target) return false;
      const { file } = target;
      if (file.tradeId !== trade._id || file.state !== '可用' || file.safetyState !== '通过' || !digest(file.contentDigest)
        || !matches(await files.readCheck(tx, fileId), task(file))
        || (firstFee ? file.version !== 3 || file.visibility !== '私有' || file.feeVersionId !== undefined
          : file.version !== 4 || file.visibility !== '按对象授权' || file.feeVersionId !== feeId)) return false;
      rows.push(file);
    }
    // Binding an existing fee and withdrawing it only recheck the original file reservations.
    if (!firstFee) return true;
    const at = current.now;
    for (const file of rows) {
      await update(files, tx, file, { version: 4, visibility: '按对象授权', feeVersionId: feeId, updatedAt: at });
    }
    const grants: { _id: string }[] = [];
    for (const viewerId of [actor, reviewer]) {
      const subjectId = viewerId === actor ? reviewer : actor;
      const version = contactVersion(await p.readContactVersion(tx, subjectId), subjectId);
      check(!!version);
      const grant = { _id: feeId + '_proof_' + grants.length, version: 1, tradeId: trade._id, round: trade.round,
        feeVersionId: feeId, scope: '当次凭据', state: '生效', viewerId, subjectId, contactVersion: version,
        grantedAt: at, createdAt: at, updatedAt: at };
      check(await files.createGrant(tx, grant) === 1);
      grants.push(grant);
    }
    const proof = { _id: feeId, tradeId: trade._id, round: trade.round, feeVersionId: feeId, complete: true,
      grantIds: grants.map(grant => grant._id), fileIds: [...ids] };
    check(await files.createScope(tx, proof) === 1);
    const evidence = await proofGrants(p.grants, tx, trade, feeId, actor, reviewer);
    check(!!evidence && evidence.proof._id === feeId && JSON.stringify(evidence.proof.grantIds) === JSON.stringify(proof.grantIds)
      && JSON.stringify(evidence.proof.fileIds) === JSON.stringify(proof.fileIds)
      && evidence.grants.every(({ grant }, index) => matches(grant, grants[index])));
    return true;
  }

  return { execute, upload, checkMedia, bind };
}
