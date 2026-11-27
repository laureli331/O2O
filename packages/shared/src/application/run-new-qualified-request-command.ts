import {
  parseErrandRequestPublicationCommand,
  type ErrandRequestPublicationPlan,
} from '../contracts/errand-request-publication';
import {
  parseRepairRequestPublicationCommand,
  type RepairRequestPublicationPlan,
} from '../contracts/repair-request-publication';
import { parseRequestApplicationCommand, type ParsedRequestApplication } from '../contracts/request-application-command';
import {
  resolveQualifiedAccount,
  type ResolveQualifiedAccountPorts,
  type ResolveQualifiedAccountResult,
} from './resolve-qualified-account';

export type NewWorkRequestCommand =
  | { readonly kind: 'repair-publication'; readonly value: RepairRequestPublicationPlan }
  | { readonly kind: 'errand-publication'; readonly value: ErrandRequestPublicationPlan }
  | { readonly kind: 'application'; readonly value: ParsedRequestApplication };

export type RunNewQualifiedRequestCommandResult<T> =
  | { readonly kind: 'handled'; readonly result: T }
  | { readonly kind: 'invalid-command'; readonly reason: string }
  | Exclude<ResolveQualifiedAccountResult, { kind: 'qualified' }>;

/**
 * Gate a new publication or application before invoking the supplied handler.
 * The server still owns operation authorization and the consistency of qualification
 * facts with the atomic write. Original-result queries use their own authorization.
 */
export async function runNewQualifiedRequestCommand<T>(
  input: unknown,
  ports: ResolveQualifiedAccountPorts,
  handle: (accountId: string, command: NewWorkRequestCommand) => Promise<T>,
): Promise<RunNewQualifiedRequestCommandResult<T>> {
  const command = parseNewWorkRequestCommand(input);
  if (command.kind === 'invalid-command') return command;

  const account = await resolveQualifiedAccount(ports);
  if (account.kind !== 'qualified') return account;

  return { kind: 'handled', result: await handle(account.accountId, command) };
}

function parseNewWorkRequestCommand(input: unknown): NewWorkRequestCommand | {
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
      return parsed.ok ? { kind: 'errand-publication', value: parsed.value } : { kind: 'invalid-command', reason: parsed.reason };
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
