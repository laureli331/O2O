import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveAccountIdentity, type ResolveAccountIdentityPorts } from '../../../../packages/shared/src/application/resolve-account-identity';
import { resolveIdentityCleanupReceipt } from '../../../../packages/shared/src/application/resolve-identity-cleanup-receipt';
import { runAccountIdentityCleanup, type RunAccountIdentityCleanupPorts } from '../../../../packages/shared/src/application/run-account-identity-cleanup';
import { sha256Utf8Hex } from '../adapters/sha256-utf8';

const hex = /^[0-9a-f]{64}$/;
const operationPattern = /^[0-9a-f]{32}$/;
const preparationLifetimeMs = 15 * 60 * 1000;
export const identityReceiptLifetimeMs = 7 * 24 * 60 * 60 * 1000;

export interface IdentityWithdrawalIntent {
  readonly accountId: string;
  readonly operationId: string;
  readonly identityVersion: number;
  readonly credentialDigest: string;
}

export interface IdentityWithdrawalDependencies<T> extends ResolveAccountIdentityPorts {
  readonly clock: () => number;
  readonly readQualification: (accountId: string) => Promise<unknown>;
  readonly readReceiptByOperation: (operationId: string) => Promise<unknown>;
  readonly transactionPorts: (intent: IdentityWithdrawalIntent) => RunAccountIdentityCleanupPorts<T>;
  readonly withdrawalsEnabled?: () => boolean;
}

/** Routes the verified-account mutation and the bearer-authorized status lookup. */
export function createIdentityWithdrawalEvent<T>(dependencies: IdentityWithdrawalDependencies<T>, signingKey: string) {
  if (!hex.test(signingKey)) throw new Error('IDENTITY_WITHDRAWAL_SIGNING_KEY_INVALID');
  const sign = (intent: IdentityWithdrawalIntent, expires: number) => createHmac('sha256', Buffer.from(signingKey, 'hex'))
    .update(JSON.stringify(['withdraw-identity-consent', 1, intent.accountId, intent.operationId,
      intent.identityVersion, intent.credentialDigest, expires])).digest('hex');

  async function query(event: Record<string, unknown>, now: number) {
    const { operationId, credential } = event;
    if (typeof operationId !== 'string' || !operationPattern.test(operationId)
      || typeof credential !== 'string' || !hex.test(credential)) return { status: 'unavailable' } as const;
    const stored = await dependencies.readReceiptByOperation(operationId);
    return resolveIdentityCleanupReceipt({ operationId, credential }, stored, now, {
      sha256Hex: sha256Utf8Hex, equalDigest,
    });
  }

  return async function identityWithdrawal(event: unknown) {
    if (!record(event)) return { status: 'rejected' } as const;
    const now = dependencies.clock();
    if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - identityReceiptLifetimeMs) {
      return { status: 'unavailable' } as const;
    }
    if (event.mode === 'query') {
      try { return await query(event, now); } catch { return { status: 'unavailable' } as const; }
    }
    if (event.mode !== 'prepare' && event.mode !== 'submit') return { status: 'rejected' } as const;

    try {
      if (dependencies.withdrawalsEnabled?.() === false) return { status: 'rejected' } as const;
      const account = await resolveAccountIdentity(dependencies);
      if (account.kind !== 'resolved') return { status: 'rejected' } as const;
      const { accountId } = account;
      const facts = await dependencies.readQualification(accountId);
      if (!record(facts) || facts.accountId !== accountId || typeof facts.identityVersion !== 'number'
        || !Number.isSafeInteger(facts.identityVersion) || facts.identityVersion < 1) return { status: 'rejected' } as const;
      const identityVersion = facts.identityVersion;

      if (event.mode === 'prepare') {
        if (!record(facts.identity) || facts.identity.state !== 'verified') return { status: 'rejected' } as const;
        const operationId = randomBytes(16).toString('hex');
        const credential = randomBytes(32).toString('hex');
        const credentialDigest = sha256Utf8Hex(credential);
        const expires = now + preparationLifetimeMs;
        const signature = sign({ accountId, operationId, identityVersion, credentialDigest }, expires);
        return { status: 'prepared', operationId, credential, ticket: `${expires}.${credentialDigest}.${signature}` } as const;
      }

      if (typeof event.operationId !== 'string' || !operationPattern.test(event.operationId)
        || typeof event.ticket !== 'string' || event.ticket.length > 150) return { status: 'rejected' } as const;
      const [expiration, credentialDigest, signature, extra] = event.ticket.split('.');
      const expires = Number(expiration);
      if (extra !== undefined || !expiration || !/^[0-9]{1,16}$/.test(expiration) || !credentialDigest || !signature
        || !Number.isSafeInteger(expires) || now >= expires || !hex.test(credentialDigest)) return { status: 'rejected' } as const;
      const intent = { accountId, operationId: event.operationId, identityVersion, credentialDigest };
      if (!equalDigest(sign(intent, expires), signature)) return { status: 'rejected' } as const;
      const outcome = await runAccountIdentityCleanup({ accountId, operationId: intent.operationId,
        kind: 'withdraw-identity-consent' }, dependencies.transactionPorts(intent));
      return { status: outcome === 'rejected' ? 'rejected' : 'completed' } as const;
    } catch {
      return { status: event.mode === 'submit' ? 'unknown' : 'unavailable' } as const;
    }
  };
}

function equalDigest(left: string, right: string) {
  return hex.test(left) && hex.test(right) && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
