import { evaluateErrandAttachmentAccess, type ErrandAttachmentAccessFacts } from '../contracts/errand-attachment-access';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts } from './resolve-account-identity';

export interface ErrandAttachmentReadInput {
  readonly taskId: string;
  readonly attachmentId: string;
}

export interface ErrandAttachmentReadGrant extends ErrandAttachmentAccessFacts {
  readonly taskId: string;
  readonly accountId: string;
  readonly currentRoundId: string;
  readonly authorizedRoundId: string;
  /** Internal immutable file reference. Never supplied by or returned to the caller. */
  readonly storageReference: string;
}

export interface ErrandAttachmentReadPorts extends ResolveAccountIdentityPorts {
  /** Read the current task, participation, attachment and applicable dispute facts together. */
  readonly readCurrentGrant: (
    request: ErrandAttachmentReadInput,
    accountId: string,
  ) => Promise<ErrandAttachmentReadGrant | null>;
  readonly maxFileBytes: number;
  /** Bound the storage read itself. Return null if the object is missing or exceeds the budget. */
  readonly readPrivateFile: (storageReference: string, maxBytes: number) => Promise<Uint8Array | null>;
}

export type ErrandAttachmentReadResult =
  | { readonly kind: 'read'; readonly bytes: Uint8Array }
  | { readonly kind: 'invalid-request' | 'denied' | 'unavailable' };

/** Server-side orchestration. A transport must apply its own limits and prevent response caching. */
export async function readErrandAttachment(
  input: unknown,
  ports: ErrandAttachmentReadPorts,
): Promise<ErrandAttachmentReadResult> {
  if (!isReadInput(input)) return { kind: 'invalid-request' };
  const { maxFileBytes } = ports;
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) return { kind: 'unavailable' };

  const request = { taskId: input.taskId, attachmentId: input.attachmentId };
  const account = await resolveAccountIdentity(ports);
  if (account.kind !== 'resolved') return { kind: 'denied' };

  try {
    const grant = await readAuthorizedGrant(request, account.accountId, ports);
    if (!grant) return { kind: 'denied' };

    const bytes = await ports.readPrivateFile(grant.storageReference, maxFileBytes);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes) return { kind: 'unavailable' };

    // The binding or the authorization may have changed while storage was being read.
    const currentAccount = await resolveAccountIdentity(ports);
    if (currentAccount.kind !== 'resolved' || currentAccount.accountId !== account.accountId) {
      return { kind: 'denied' };
    }
    const current = await readAuthorizedGrant(request, currentAccount.accountId, ports);
    if (!current || current.roundId !== grant.roundId || current.storageReference !== grant.storageReference) {
      return { kind: 'denied' };
    }
    return { kind: 'read', bytes };
  } catch {
    return { kind: 'unavailable' };
  }
}

async function readAuthorizedGrant(
  request: ErrandAttachmentReadInput,
  accountId: string,
  ports: ErrandAttachmentReadPorts,
): Promise<{ readonly roundId: string; readonly storageReference: string } | null> {
  const grant = await ports.readCurrentGrant(request, accountId);
  if (!grant || grant.taskId !== request.taskId || grant.attachmentId !== request.attachmentId
    || grant.accountId !== accountId || !isNonblankString(grant.currentRoundId)
    || grant.authorizedRoundId !== grant.currentRoundId || !isNonblankString(grant.storageReference)
    || !evaluateErrandAttachmentAccess(grant).allowed) {
    return null;
  }
  return { roundId: grant.currentRoundId, storageReference: grant.storageReference };
}

function isReadInput(input: unknown): input is ErrandAttachmentReadInput {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    && Object.keys(input).length === 2
    && Object.hasOwn(input, 'taskId') && 'taskId' in input && isNonblankString(input.taskId)
    && Object.hasOwn(input, 'attachmentId') && 'attachmentId' in input && isNonblankString(input.attachmentId);
}

function isNonblankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
