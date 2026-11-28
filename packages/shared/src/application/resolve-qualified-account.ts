import { evaluateAccountQualification, type AccountQualificationDecision } from '../contracts/account-qualification';
import {
  resolveAccountIdentity,
  type ResolveAccountIdentityPorts,
  type ResolveAccountIdentityResult,
} from './resolve-account-identity';

export interface ResolveQualifiedAccountPorts extends ResolveAccountIdentityPorts {
  /** Load the current SP09 qualification facts for the resolved internal account. */
  readonly readAccountQualificationFacts: (accountId: string) => Promise<unknown>;
}

export type ResolveQualifiedAccountResult =
  | { readonly kind: 'qualified'; readonly accountId: string }
  | { readonly kind: 'identity-denied'; readonly reason: Exclude<ResolveAccountIdentityResult, { kind: 'resolved' }>['kind'] }
  | { readonly kind: 'qualification-denied'; readonly reason: Extract<AccountQualificationDecision, { qualified: false }>['reason'] };

/** Resolve the server's verified account and check its current identity eligibility for work. */
export async function resolveQualifiedAccount(ports: ResolveQualifiedAccountPorts): Promise<ResolveQualifiedAccountResult> {
  const identity = await resolveAccountIdentity(ports);
  if (identity.kind !== 'resolved') {
    return { kind: 'identity-denied', reason: identity.kind };
  }

  let facts: unknown;
  try {
    facts = await ports.readAccountQualificationFacts(identity.accountId);
  } catch {
    return { kind: 'qualification-denied', reason: 'qualification-unavailable' };
  }

  const decision = evaluateAccountQualification(identity.accountId, facts);
  return decision.qualified
    ? { kind: 'qualified', accountId: identity.accountId }
    : { kind: 'qualification-denied', reason: decision.reason };
}
