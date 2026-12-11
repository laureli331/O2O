import { createHash, timingSafeEqual } from 'node:crypto';
import { resolveTencentIdentityVerification } from '../../apps/cloud-functions/src/adapters/tencent-identity-verification';
import { resolveQualifiedAccount } from '../../packages/shared/src/application/resolve-qualified-account';

export const environmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
export const collectionName = 'e03_qualification_probe';

interface ProbeCollection {
  add(document: { _id: string; value: unknown }): Promise<unknown>;
  doc(id: string): { get(): Promise<unknown> };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createProbe(runtimeEnvironment: string | undefined, digest: string, openCollection: () => ProbeCollection) {
  return async (event: unknown) => {
    if (runtimeEnvironment !== environmentId) return { ok: false, code: 'wrong-environment' };
    if (!isRecord(event) || typeof event.token !== 'string' || !/^[a-f0-9]{64}$/.test(event.token)
      || !/^[a-f0-9]{64}$/.test(digest)
      || !timingSafeEqual(createHash('sha256').update(event.token).digest(), Buffer.from(digest, 'hex'))) {
      return { ok: false, code: 'unauthorized' };
    }

    let stage = 'open';
    try {
      const collection = openCollection();
      const accountId = 'e03-synthetic-account';
      const principal = { appId: 'e03-synthetic-app', openId: 'e03-synthetic-user' };
      const requestId = 'e03-synthetic-supplier-request';
      const identity = await resolveTencentIdentityVerification(
        async () => ({ Result: '0', RequestId: requestId }), () => '2000-01-01', '2026-12-11',
      );
      const facts = { accountId, phoneVerification: 'verified', identity };
      const snapshot = JSON.parse(JSON.stringify(facts)) as unknown;

      async function persistAndRead(id: string, value: unknown): Promise<unknown> {
        const receipt = await collection.add({ _id: id, value });
        if (!isRecord(receipt) || receipt.id !== id) throw new Error('write-unconfirmed');
        const reply = await collection.doc(id).get();
        if (!isRecord(reply) || !Array.isArray(reply.data) || reply.data.length !== 1) throw new Error('read-unconfirmed');
        const record: unknown = reply.data[0];
        if (!isRecord(record) || record._id !== id || !Object.hasOwn(record, 'value')) throw new Error('read-unconfirmed');
        return record.value;
      }

      stage = 'persist';
      const storedSnapshot = await persistAndRead('snapshot', snapshot);
      const current = await persistAndRead('revoked', { ...facts, identity: { state: 'expired' } });
      const bindings = await persistAndRead('unbound', []);
      stage = 'qualify';
      const resolve = (currentFacts: unknown, currentBindings: unknown) => resolveQualifiedAccount({
        expectedWechatAppId: principal.appId,
        readVerifiedWechatIdentity: async () => principal,
        findWechatAccountBindings: async () => currentBindings,
        readAccountQualificationFacts: async () => currentFacts,
      });
      const activeBindings = [{ ...principal, accountId }];
      const before = await resolve(storedSnapshot, activeBindings);
      const revoked = await resolve(current, activeBindings);
      const unbound = await resolve(storedSnapshot, bindings);
      const checks = {
        active: before.kind === 'qualified',
        revoked: revoked.kind === 'qualification-denied' && revoked.reason === 'identity-verification-required',
        unbound: unbound.kind === 'identity-denied',
        requestIdOmitted: !JSON.stringify([storedSnapshot, current, bindings]).includes(requestId),
      };
      return { ok: Object.values(checks).every(Boolean), checks };
    } catch {
      return { ok: false, code: 'probe-unconfirmed', stage };
    }
  };
}
