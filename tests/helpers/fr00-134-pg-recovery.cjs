'use strict';

// Offline integration test using the locked PGlite development dependency.
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { controlledAnchor } = require('./fr00-114-anchor.cjs');
const { window } = require('./fr00-128-worker.cjs');
const { fixture, applicant, command, executor } = require('./fr00-134-admission.cjs');
const { slots } = require('../../tools/fr00-116-repair-limits.cjs');

const schema = `
  CREATE ROLE trial_executor;
  CREATE SCHEMA trial;
  CREATE TABLE trial.control (
    batch text PRIMARY KEY, generation integer NOT NULL, enabled boolean NOT NULL,
    principal text NOT NULL, authorized_request jsonb NOT NULL
  );
  CREATE TABLE trial.fees (object_id text PRIMARY KEY);
  CREATE TABLE trial.receipts (operation_key text PRIMARY KEY, attempt integer, payload jsonb);
  CREATE TABLE trial.notices (recipient text PRIMARY KEY);
  CREATE TABLE trial.commissions (trade_id text PRIMARY KEY);
  CREATE FUNCTION trial.receive(target_batch text, ticket jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DECLARE
    gate trial.control%ROWTYPE;
  BEGIN
    SELECT * INTO gate FROM trial.control WHERE batch = target_batch FOR UPDATE;
    IF NOT FOUND OR NOT gate.enabled OR gate.principal IS DISTINCT FROM ticket->>'principal'
       OR to_jsonb(gate.generation) IS DISTINCT FROM ticket->'generation'
       OR gate.authorized_request IS DISTINCT FROM ticket->'request'
       OR ticket->>'type' IS DISTINCT FROM 'permit' THEN
      RAISE EXCEPTION 'permit rejected before business write' USING ERRCODE = '42501';
    END IF;
    INSERT INTO trial.fees VALUES (ticket->'request'->>'feeObject');
    INSERT INTO trial.receipts VALUES (ticket->'request'->>'key', (ticket->>'sequence')::integer, ticket);
    INSERT INTO trial.notices VALUES (ticket->'request'->>'subject'), ('synthetic-owner');
  END $$;
  REVOKE EXECUTE ON FUNCTION trial.receive(text, jsonb) FROM PUBLIC;
  GRANT USAGE ON SCHEMA trial TO trial_executor;
  GRANT EXECUTE ON FUNCTION trial.receive(text, jsonb) TO trial_executor;
`;

async function businessRows(db) {
  const { rows } = await db.query(`
    SELECT (SELECT count(*)::int FROM trial.fees) AS fees,
           (SELECT count(*)::int FROM trial.receipts) AS receipts,
           (SELECT count(*)::int FROM trial.notices) AS notices,
           (SELECT count(*)::int FROM trial.commissions) AS commissions
  `);
  return rows[0];
}

const empty = { fees: 0, receipts: 0, notices: 0, commissions: 0 };
const committed = { fees: 1, receipts: 1, notices: 2, commissions: 0 };
const denied = { code: '42501', message: 'permit rejected before business write' };

async function receive(db, permit) {
  await db.exec('SET ROLE trial_executor');
  try {
    await db.query('SELECT trial.receive($1, $2::jsonb)', [window.batchId, JSON.stringify(permit)]);
  } finally {
    await db.exec('RESET ROLE');
  }
}

async function createTrial(t) {
  const model = fixture();
  const admission = model.admit(applicant, command);
  const business = model.snapshotBusiness();
  const original = await PGlite.create();
  t.after(() => original.close());
  await original.exec(schema);
  await original.query('INSERT INTO trial.control VALUES ($1, $2, true, $3, $4::jsonb)',
    [window.batchId, executor.generation, executor.principal, JSON.stringify(command)]);
  const snapshot = await original.dumpDataDir();
  const permit = model.issue(applicant, admission);
  model.send(permit);
  return { model, business, original, snapshot, permit };
}

async function restore(t, snapshot) {
  const db = await PGlite.create({ loadDataDir: snapshot });
  t.after(() => db.close());
  assert.deepEqual(await businessRows(db), empty);
  return db;
}

async function closeGeneration(db, permit) {
  const nextGeneration = permit.generation + 1;
  const changed = await db.query(`
    UPDATE trial.control SET generation = $1, enabled = false
    WHERE batch = $2 AND generation = $3 RETURNING generation
  `, [nextGeneration, window.batchId, permit.generation]);
  assert.deepEqual(changed.rows, [{ generation: nextGeneration }]);
  return nextGeneration;
}

test('FR00-134 negative control: an old PostgreSQL snapshot accepts the original permit', async t => {
  const { model, business, original, snapshot, permit } = await createTrial(t);
  await receive(original, permit);
  assert.deepEqual(await businessRows(original), committed);
  model.restoreBusiness(business);
  const frozen = model.independent.read(window);
  assert.equal(frozen.receipts[0].sdk, slots.A);
  assert.deepEqual(frozen.receipts.map(event => event.type), ['admission', 'permit', 'send-intent', 'recovery-freeze']);

  const restored = await restore(t, snapshot);
  await assert.rejects(receive(restored, { ...permit, request: { ...command, digest: 'other' } }), denied);
  await assert.rejects(receive(restored, { ...permit, generation: undefined }), denied);
  assert.deepEqual(await businessRows(restored), empty);
  // The already transmitted packet goes directly to SQL, bypassing the sender's checks.
  await receive(restored, permit);
  assert.deepEqual(await businessRows(restored), committed);

  const fenced = await restore(t, snapshot);
  await fenced.exec('SET ROLE trial_executor');
  await assert.rejects(fenced.exec('UPDATE trial.control SET enabled = true'), { code: '42501' });
  await assert.rejects(fenced.exec("INSERT INTO trial.fees VALUES ('other')"), { code: '42501' });
  await fenced.exec('RESET ROLE');
  const nextGeneration = await closeGeneration(fenced, permit);
  await assert.rejects(receive(fenced, permit), denied);
  assert.deepEqual(await businessRows(fenced), empty);
  // Reopening is a test-only positive control, not an approval to resume a frozen batch.
  await fenced.exec('UPDATE trial.control SET enabled = true');
  await assert.rejects(receive(fenced, permit), denied);
  assert.deepEqual(await businessRows(fenced), empty);
  await fenced.exec('DELETE FROM trial.control');
  await assert.rejects(receive(fenced, permit), denied);
  assert.deepEqual(await businessRows(fenced), empty);
  await fenced.query('INSERT INTO trial.control VALUES ($1, $2, true, $3, $4::jsonb)',
    [window.batchId, nextGeneration, executor.principal, JSON.stringify(command)]);
  assert.deepEqual(model.independent.read(window), frozen);
  assert.deepEqual(model.counts, { firstSends: 1, pgTakes: 0 });
  await receive(fenced, { ...permit, generation: nextGeneration });
  assert.deepEqual(await businessRows(fenced), committed);
});

test('FR00-134 negative control: fencing only the restored database leaves the original session able to commit', async t => {
  const { model, business, original, snapshot, permit } = await createTrial(t);
  await original.exec('SET ROLE trial_executor');
  await original.exec('PREPARE delayed(text, jsonb) AS SELECT trial.receive($1, $2)');
  model.restoreBusiness(business);
  const frozen = model.independent.read(window);
  const restored = await restore(t, snapshot);
  await closeGeneration(restored, permit);
  await assert.rejects(receive(restored, permit), denied);
  // The prepared statement stays on the original session throughout the switch.
  await original.exec(`EXECUTE delayed('${window.batchId}', '${JSON.stringify(permit)}')`);
  await original.exec('RESET ROLE');
  assert.deepEqual(await businessRows(original), committed);
  assert.deepEqual(await businessRows(restored), empty);
  assert.deepEqual(model.independent.read(window), frozen);
});

test('FR00-134 negative control: rolling back the first fence leaves the restored copy open', async t => {
  const { model, business, original, snapshot, permit } = await createTrial(t);
  model.restoreBusiness(business);
  const frozen = model.independent.read(window);
  await closeGeneration(original, permit);
  await assert.rejects(receive(original, permit), denied);
  const interrupted = await restore(t, snapshot);
  await interrupted.exec('BEGIN');
  await closeGeneration(interrupted, permit);
  await interrupted.exec('ROLLBACK');
  await receive(interrupted, permit);
  assert.deepEqual(await businessRows(interrupted), committed);
  const verified = await restore(t, snapshot);
  await closeGeneration(verified, permit);
  await assert.rejects(receive(verified, permit), denied);
  assert.deepEqual(await businessRows(verified), empty);
  assert.deepEqual(await businessRows(original), empty);
  assert.deepEqual(model.independent.read(window), frozen);
});

const executeDenied = { code: '42501', message: 'permission denied for function receive' };

async function shutReceiver(db) {
  await db.transaction(async tx => {
    await tx.query('UPDATE trial.control SET enabled = false WHERE batch = $1', [window.batchId]);
    await tx.exec('REVOKE EXECUTE ON FUNCTION trial.receive(text, jsonb) FROM trial_executor');
  });
}

async function receiverState(db) {
  const { rows } = await db.query(`
    SELECT generation, enabled,
           has_function_privilege('trial_executor', 'trial.receive(text,jsonb)', 'execute') AS executable
    FROM trial.control WHERE batch = $1
  `, [window.batchId]);
  assert.equal(rows.length, 1);
  return rows[0];
}

function recoveryGeneration(directory) {
  const { head, receipts } = controlledAnchor(directory).read(window);
  assert.deepEqual(head.window, window);
  assert.ok(head.stopped && receipts?.some(event => event.type === 'recovery-freeze'),
    'independent recovery proof unavailable');
  return head.generation;
}

async function storeRecoveryGeneration(tx, generation, request) {
  const { rows } = await tx.query(`
    UPDATE trial.control SET generation = $2, authorized_request = $3::jsonb
    WHERE batch = $1 AND NOT enabled AND generation < $2 RETURNING generation
  `, [window.batchId, generation, JSON.stringify(request)]);
  assert.deepEqual(rows, [{ generation }]);
}

async function approveRestoredReceiver(original, restored, directory, approval) {
  const generation = recoveryGeneration(directory);
  assert.deepEqual(approval, { batch: window.batchId, generation, receiver: 'restored' },
    'explicit restored receiver approval required');
  const originalState = await receiverState(original);
  assert.equal(originalState.enabled, false);
  assert.equal(originalState.executable, false);
  await restored.transaction(async tx => {
    assert.deepEqual(await receiverState(tx), { generation, enabled: false, executable: false },
      'restored receiver generation or fence not verified');
    await tx.query('UPDATE trial.control SET enabled = true WHERE batch = $1', [window.batchId]);
    await tx.exec('GRANT EXECUTE ON FUNCTION trial.receive(text, jsonb) TO trial_executor');
  });
}

test('FR00-134 recovery closes the original and restored receivers before advancing and approving a new generation', async t => {
  const { model, business, original, snapshot, permit } = await createTrial(t);
  await original.exec('SET ROLE trial_executor');
  await original.exec('PREPARE delayed(text, jsonb) AS SELECT trial.receive($1, $2)');
  const { rows: [session] } = await original.query('SELECT pg_backend_pid() AS pid');
  await original.exec('RESET ROLE');
  await shutReceiver(original);
  assert.deepEqual(await receiverState(original), { generation: permit.generation, enabled: false, executable: false });
  await assert.rejects(receive(original, permit), executeDenied);
  assert.deepEqual(await businessRows(original), empty);

  model.restoreBusiness(business);
  const before = model.independent.read(window);
  // PGlite has no listener in this fixture. Only the fixture can access the
  // restored image until it has installed a separate, committed SQL fence.
  const restored = await restore(t, snapshot);
  await shutReceiver(restored);
  const originalGeneration = { generation: before.head.generation, enabled: false, executable: false };
  assert.deepEqual(await receiverState(restored), originalGeneration);
  await assert.rejects(receive(restored, permit), executeDenied);
  await assert.rejects(approveRestoredReceiver(original, restored, model.independent.directory),
    /independent recovery proof unavailable/);

  assert.equal(model.independent.stop(window, before.head.generation), true);
  const generation = recoveryGeneration(model.independent.directory);
  assert.equal(generation, before.head.generation + 1);
  const approval = { batch: window.batchId, generation, receiver: 'restored' };
  const request = { ...command, feeObject: 'synthetic-probe-fee', key: 'synthetic-probe',
    requestId: 'synthetic-probe', digest: 'probe-content' };
  const probe = { type: 'permit', sequence: permit.sequence + 1, principal: executor.principal, generation, request };
  await assert.rejects(approveRestoredReceiver(original, restored, model.independent.directory, approval),
    /restored receiver generation or fence not verified/);

  const interrupted = new Error('interrupted before generation commit');
  await assert.rejects(restored.transaction(async tx => {
    await storeRecoveryGeneration(tx, generation, request);
    throw interrupted;
  }), interrupted);
  assert.deepEqual(await receiverState(restored), originalGeneration);
  await assert.rejects(receive(restored, permit), executeDenied);
  await assert.rejects(receive(restored, probe), executeDenied);
  assert.deepEqual(await businessRows(restored), empty);

  await restored.transaction(tx => storeRecoveryGeneration(tx, generation, request));
  const persisted = await restored.dumpDataDir();
  const reopened = await restore(t, persisted);
  assert.deepEqual(await receiverState(reopened), { generation, enabled: false, executable: false });
  await assert.rejects(approveRestoredReceiver(original, reopened, join(model.independent.directory, 'missing'), approval),
    { code: 'ENOENT' });
  await assert.rejects(approveRestoredReceiver(original, reopened, model.independent.directory),
    /explicit restored receiver approval required/);
  await assert.rejects(approveRestoredReceiver(original, reopened, model.independent.directory,
    { ...approval, receiver: 'original' }), /explicit restored receiver approval required/);
  await assert.rejects(receive(reopened, permit), executeDenied);
  await assert.rejects(receive(reopened, probe), executeDenied);
  assert.deepEqual(await businessRows(reopened), empty);

  await approveRestoredReceiver(original, reopened, model.independent.directory, approval);
  await assert.rejects(receive(reopened, permit), denied);
  await assert.rejects(receive(reopened, { ...permit, generation }), denied);
  assert.deepEqual(await businessRows(reopened), empty);
  await receive(reopened, probe);
  assert.deepEqual(await businessRows(reopened), committed);
  assert.deepEqual((await reopened.query('SELECT operation_key, payload FROM trial.receipts')).rows,
    [{ operation_key: request.key, payload: probe }]);

  // PREPARE predates shutdown, EXECUTE follows approval of the other receiver.
  await original.exec('SET ROLE trial_executor');
  const { rows: [oldSession] } = await original.query('SELECT pg_backend_pid() AS pid');
  assert.deepEqual(oldSession, session);
  await assert.rejects(original.exec(`EXECUTE delayed('${window.batchId}', '${JSON.stringify(permit)}')`),
    executeDenied);
  await original.exec('RESET ROLE');
  await assert.rejects(receive(original, probe), executeDenied);
  assert.deepEqual(await businessRows(original), empty);
  assert.deepEqual(await receiverState(restored), { generation, enabled: false, executable: false });

  const after = controlledAnchor(model.independent.directory).read(window);
  assert.deepEqual(after, { ...before, head: { ...before.head, generation, stopped: true } });
  assert.equal(after.receipts[0].sdk, 128);
  assert.deepEqual(after.receipts.map(event => event.type), ['admission', 'permit', 'send-intent', 'recovery-freeze']);
  model.bind({ fresh: true, isolatedExecutor: true });
  assert.throws(() => model.admit(applicant, command), /business recovery frozen/);
  assert.throws(() => model.issue(applicant, after.receipts[0]), /business recovery frozen/);
  assert.throws(() => model.send(permit), /no live permit handoff/);
  assert.throws(() => model.deliver(permit), /business recovery frozen/);
  assert.deepEqual(model.independent.read(window), after);
  assert.deepEqual(model.counts, { firstSends: 1, pgTakes: 0 });
});
