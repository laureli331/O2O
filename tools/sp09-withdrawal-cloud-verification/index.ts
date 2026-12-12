import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createCloudBaseIdentityWithdrawal, createCloudBaseIdentityReceiptSweep, sp09BindingDocumentId,
  sp09FreeAiMonthDocumentId, type CloudBaseIdentityDatabase, type CloudBaseIdentityTransaction,
} from '../../apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase';
import { createIdentityWithdrawalEvent } from '../../apps/cloud-functions/src/entrypoints/identity-withdrawal-event';
import { createIdentityWithdrawalClient, parseIdentityReceiptQuery } from '../../packages/shared/src/application/identity-withdrawal-client';
import { runNewQualifiedRequestCommand } from '../../packages/shared/src/application/run-new-qualified-request-command';

export const environmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
export const collections = {
  bindings: 'e03_sp09_bindings', controls: 'e03_sp09_controls', qualifications: 'e03_sp09_qualifications',
  freeAi: 'e03_sp09_free_ai', receipts: 'e03_sp09_receipts',
} as const;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const application = { protocolVersion: 1, requestId: 'apply', objectId: 'repair', operation: 'repair.apply',
  operationKey: 'apply-key', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };

export function createVerification<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>, runtimeEnvironment: string | undefined,
  config: { readonly tokenDigest: string; readonly expiresAt: number }, clock = Date.now,
) {
  return async (event: unknown) => {
    const now = clock();
    if (runtimeEnvironment !== environmentId || !hex.test(config.tokenDigest) || !Number.isSafeInteger(config.expiresAt)
      || now >= config.expiresAt || !row(event) || typeof event.token !== 'string' || !hex.test(event.token)
      || !timingSafeEqual(Buffer.from(digest(event.token), 'hex'), Buffer.from(config.tokenDigest, 'hex'))) {
      return { ok: false, stage: 'scope' };
    }
    const scenario = event.mode;
    if (scenario !== 'withdrawal-first' && scenario !== 'business-first' && scenario !== 'sweep') return { ok: false, stage: 'mode' };
    let stage = 'seed';
    try {
      const run = randomBytes(16).toString('hex');
      if (scenario === 'sweep') {
        const backlogId = `${run}-backlog`;
        const dueId = `${run}-due`;
        const activeId = `${run}-active`;
        for (const [id, expiresAtMs] of [[backlogId, now - 11 * 60_000], [dueId, now], [activeId, now + 60_000]] as const) {
          await add(db, collections.receipts, id, { operationId: id, expiresAtMs, status: 'completed' });
        }
        stage = 'sweep';
        const sweep = (interrupt: boolean) => createCloudBaseIdentityReceiptSweep({
          command: db.command, startTransaction: () => db.startTransaction(),
          collection(name) {
            const original = db.collection(name);
            return { doc: id => original.doc(id), add: value => original.add(value), where(match) {
              const query = original.where(match);
              return { get: () => query.get(), limit: n => query.limit(n), orderBy: (key, direction) => query.orderBy(key, direction),
                async remove() {
                  if ((match._id !== backlogId && match._id !== dueId) || (interrupt && match._id === backlogId)) {
                    throw new Error('synthetic deletion interruption');
                  }
                  return query.remove();
                } };
            } };
          },
        }, collections.receipts, () => now, 1);
        const intactSweep = sweep(false);
        const failedSweep = sweep(true);
        const interrupted = await failedSweep();
        const first = await intactSweep();
        const second = await intactSweep();
        const repeated = await intactSweep();
        const checks = { alertAtElevenMinutes: interrupted.alert && interrupted.backlogMs === 11 * 60_000 && interrupted.failed === 1,
          recovered: first.deleted === 1 && second.deleted === 1 && !second.alert,
          activePreserved: await exists(collections.receipts, activeId), repeated: repeated.deleted === 0 && repeated.scanned === 0,
          expiredAbsent: !await exists(collections.receipts, dueId) && !await exists(collections.receipts, backlogId) };
        return { ok: Object.values(checks).every(Boolean), scenario, checks };
      }

      const accountId = `e03-${run}`;
      const witnessId = `${accountId}-application`;
      const principal = { appId: 'e03-synthetic-wechat', openId: run };
      const proofKey = randomBytes(32).toString('hex');
      const subject = digest(run);
      const month = new Date(now + 8 * 3600_000).toISOString().slice(0, 7);
      const freeId = sp09FreeAiMonthDocumentId(subject, month);
      const identity = { expectedWechatAppId: principal.appId, readVerifiedWechatIdentity: async () => principal, clock };
      const store = createCloudBaseIdentityWithdrawal(db, collections, identity);
      const server = createIdentityWithdrawalEvent(store.dependencies, proofKey);
      const bindingId = sp09BindingDocumentId(principal);
      await add(db, collections.bindings, bindingId, { ...principal, accountId, active: true });
      await add(db, collections.controls, accountId, { accountId, revision: 1 });
      await add(db, collections.qualifications, accountId, { accountId, identityVersion: 1, phoneVerification: 'verified',
        identity: { state: 'verified', completedYears: 24 }, verifiedAt: now, freeAiDedupSubject: subject });
      await add(db, collections.freeAi, freeId, { subject, month });

      stage = 'prepare';
      const events: string[] = [];
      const prepared = await server({ mode: 'prepare' });
      if (prepared.status !== 'prepared') return { ok: false, scenario, stage };
      const submission = { mode: 'submit', operationId: prepared.operationId, ticket: prepared.ticket };
      const clientQuery = `${prepared.operationId} ${prepared.credential}`;
      const client = createIdentityWithdrawalClient({ invoke: server });
      if (!parseIdentityReceiptQuery(clientQuery) || await client.query(clientQuery) !== 'unavailable') {
        return { ok: false, scenario, stage: 'uncommitted-visible' };
      }

      const business = (id: string, beforeWrite?: () => Promise<void>) => runNewQualifiedRequestCommand(application, {
        ...identity, ...store,
        async readAccountControl(tx, owner) {
          const result = await store.readAccountControl(tx, owner);
          if (beforeWrite) { losingTx = tx; await beforeWrite(); }
          return result;
        },
      }, async tx => {
        await add(tx, collections.freeAi, id, { syntheticApplication: true, owner: accountId });
        return 'accepted';
      });

      let losingTx: T | undefined;
      let oldRejected = false;
      stage = 'interleave';
      if (scenario === 'withdrawal-first') {
        try {
          await business(witnessId, async () => {
            if ((await server(submission)).status === 'completed') events.push('withdrawal');
          });
        } catch { oldRejected = losingTx?.aborted === true; }
      } else {
        const delayedServer = createIdentityWithdrawalEvent<T>({ ...store.dependencies,
          transactionPorts: intent => {
            const ports = store.dependencies.transactionPorts(intent);
            return { ...ports, async readAccountControl(tx, owner) {
              const current = await ports.readAccountControl(tx, owner);
              losingTx = tx;
              if ((await business(witnessId)).kind === 'handled') events.push('business');
              return current;
            } };
          },
        }, proofKey);
        const pending = await delayedServer(submission);
        oldRejected = pending.status === 'unknown' && losingTx?.aborted === true;
        stage = 'withdrawal-retry';
        if (oldRejected && await client.query(clientQuery) === 'unavailable' && (await server(submission)).status === 'completed') {
          events.push('withdrawal');
        }
      }

      stage = 'readback';
      const bindings = await store.dependencies.findWechatAccountBindings(principal);
      const trustedBinding: unknown = Array.isArray(bindings) && bindings.length === 1 ? bindings[0] : null;
      const current = await store.dependencies.readQualification(accountId);
      const control = await get(collections.controls, accountId);
      const expectedRevision = scenario === 'business-first' ? 3 : 2;
      const checks = { orderedCommits: events.join(',') === (scenario === 'business-first' ? 'business,withdrawal' : 'withdrawal'),
        staleRolledBack: oldRejected, bindingRetained: row(trustedBinding) && trustedBinding.accountId === accountId,
        qualificationRemoved: row(current) && !Object.hasOwn(current, 'verifiedAt') && !Object.hasOwn(current, 'freeAiDedupSubject')
          && row(current.identity) && current.identity.state === 'expired' && !Object.hasOwn(current.identity, 'completedYears'),
        dedupRemoved: !await exists(collections.freeAi, freeId), controlRevision: control?.revision === expectedRevision,
        originalBusiness: await exists(collections.freeAi, witnessId) === (scenario === 'business-first'),
        laterBusinessDenied: (await business(`${witnessId}-later`)).kind === 'qualification-denied'
          && !await exists(collections.freeAi, `${witnessId}-later`),
        receiptAvailable: await client.query(clientQuery) === 'completed',
        forgedCredentialDenied: await client.query(`${prepared.operationId} ${'f'.repeat(64)}`) === 'unavailable',
      };
      return { ok: Object.values(checks).every(Boolean), scenario, checks };
    } catch {
      return { ok: false, scenario, stage };
    }
  };

  async function get(name: string, id: string) {
    try {
      const reply = await db.collection(name).doc(id).get();
      if (row(reply) && reply.code === 'DOCUMENT_NOT_FOUND') return null;
      if (!row(reply) || reply.code || !Array.isArray(reply.data) || reply.data.length > 1) throw new Error('fixture-read');
      if (reply.data.length === 0) return null;
      const value: unknown = reply.data[0];
      if (!row(value) || value._id !== id) throw new Error('fixture-id');
      return value;
    } catch (error) {
      if (row(error) && error.code === 'DOCUMENT_NOT_FOUND') return null;
      throw error;
    }
  }

  async function exists(name: string, id: string) { return await get(name, id) !== null; }
}

async function add(session: Pick<CloudBaseIdentityTransaction, 'collection'>, name: string, id: string, value: Record<string, unknown>) {
  const reply = await session.collection(name).add({ ...value, _id: id });
  if (!row(reply) || reply.code || reply.id !== id) throw new Error('fixture-insert');
}

function row(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
