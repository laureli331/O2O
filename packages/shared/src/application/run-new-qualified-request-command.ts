import {
  parseErrandRequestPublicationCommand,
  type ErrandRequestPublicationPlan,
} from '../contracts/errand-request-publication';
import {
  parseRepairRequestPublicationCommand,
  type RepairRequestPublicationPlan,
} from '../contracts/repair-request-publication';
import { parseRequestApplicationCommand, type ParsedRequestApplication } from '../contracts/request-application-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import {
  resolveQualifiedAccount,
  type ResolveQualifiedAccountResult,
} from './resolve-qualified-account';
import type { ResolveAccountIdentityPorts, VerifiedWechatIdentity } from './resolve-account-identity';

export type NewWorkRequestCommand =
  | { readonly kind: 'repair-publication'; readonly value: RepairRequestPublicationPlan }
  | { readonly kind: 'errand-publication'; readonly value: ErrandRequestPublicationPlan }
  | { readonly kind: 'application'; readonly value: ParsedRequestApplication };

export type RunNewQualifiedRequestCommandResult<T> =
  | { readonly kind: 'handled'; readonly result: T }
  | { readonly kind: 'invalid-command'; readonly reason: string }
  | Exclude<ResolveQualifiedAccountResult, { kind: 'qualified' }>;

export interface RunNewQualifiedRequestCommandPorts<TTransaction>
  extends Pick<ResolveAccountIdentityPorts, 'expectedWechatAppId' | 'readVerifiedWechatIdentity'>,
    AccountWriteControlStore<TTransaction> {
  /** Run the callback once, returning its result only after a confirmed commit. */
  readonly runAtomic: <T>(work: (transaction: TTransaction) => Promise<T>) => Promise<T>;
  /** Binding changes must update the same account control record. */
  readonly findWechatAccountBindingsForWrite: (transaction: TTransaction, identity: VerifiedWechatIdentity) => Promise<unknown>;
  /** Eligibility changes must update the same account control record. */
  readonly readAccountQualificationForWrite: (transaction: TTransaction, accountId: string) => Promise<unknown>;
}

/**
 * Gate a new publication or application before invoking the supplied handler.
 * The adapter supplies verified request context, transaction isolation and operation
 * authorization. Original-result queries use their own authorization.
 */
export async function runNewQualifiedRequestCommand<TTransaction, T>(
  input: unknown,
  ports: RunNewQualifiedRequestCommandPorts<TTransaction>,
  handle: (transaction: TTransaction, accountId: string, command: NewWorkRequestCommand) => Promise<T>,
): Promise<RunNewQualifiedRequestCommandResult<T>> {
  const command = parseNewWorkRequestCommand(input);
  if (command.kind === 'invalid-command') return command;

  let callbackStarted = false;
  return ports.runAtomic(async (transaction) => {
    if (callbackStarted) throw new Error('QUALIFIED_REQUEST_TRANSACTION_REENTERED');
    callbackStarted = true;
    const account = await resolveQualifiedAccount({
      expectedWechatAppId: ports.expectedWechatAppId,
      readVerifiedWechatIdentity: () => ports.readVerifiedWechatIdentity(),
      findWechatAccountBindings: (identity) => ports.findWechatAccountBindingsForWrite(transaction, identity),
      readAccountQualificationFacts: (accountId) => ports.readAccountQualificationForWrite(transaction, accountId),
    });
    if (account.kind !== 'qualified') return account;

    await claimAccountWriteControl(transaction, account.accountId, ports);
    return { kind: 'handled', result: await handle(transaction, account.accountId, command) };
  });
}

export function parseNewWorkRequestCommand(input: unknown): NewWorkRequestCommand | {
  readonly kind: 'invalid-command'; readonly reason: string;
} {
  if (typeof input !== 'object' || input === null || Array.isArray(input)
    || !('operation' in input) || !Object.hasOwn(input, 'operation')) {
    return { kind: 'invalid-command', reason: 'invalid-operation' };
  }

  switch (input.operation) {
    case 'repair.publish': {
      const parsed = parseRepairRequestPublicationCommand(input);
      return parsed.ok ? { kind: 'repair-publication', value: parsed.value } : { kind: 'invalid-command', reason: parsed.reason };
    }
    case 'errand.publish': {
      const parsed = parseErrandRequestPublicationCommand(input);
      if (!parsed.ok) return { kind: 'invalid-command', reason: parsed.reason };
      if (parsed.value.privateProjection.attachmentAssetIds.length > 0) {
        return { kind: 'invalid-command', reason: 'errand-attachments-disabled' };
      }
      return { kind: 'errand-publication', value: parsed.value };
    }
    case 'repair.apply':
    case 'errand.apply': {
      const parsed = parseRequestApplicationCommand(input);
      return parsed.ok ? { kind: 'application', value: parsed.value } : { kind: 'invalid-command', reason: parsed.reason };
    }
    default:
      return { kind: 'invalid-command', reason: 'invalid-operation' };
  }
}
