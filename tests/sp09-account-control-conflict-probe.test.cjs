'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { probeAccountControlConflict } = require('./helpers/account-control-conflict-probe.cjs');

function createSyntheticAdapter({ conflictAt, commitUnknown, persistWitness, changeUnconfirmed,
  initialWitness = 'absent', finalWitnessUnknown, rollbackUnknown } = {}) {
  const calls = [];
  let revision = 7;
  let witness = initialWitness;
  let readCount = 0;
  const conflict = () => Object.assign(new Error('synthetic conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' });
  const writer = {
    aborted: false,
    async readControlRevision() { calls.push('read-old-control'); return revision; },
    async writeControl(nextRevision) {
      calls.push('write-old-control');
      assert.equal(revision, 8, 'the new transaction must already have updated the control');
      assert.equal(nextRevision, 8, 'the old writer must use the snapshot it originally read');
      if (conflictAt === 'write-control') throw conflict();
      return 1;
    },
    async writeBusinessWitness() { calls.push('stage-business'); },
    async commit() {
      calls.push('commit-old');
      if (persistWitness) witness = 'present';
      if (conflictAt === 'commit') throw conflict();
      if (commitUnknown) throw new Error('synthetic loss of commit receipt');
      return {};
    },
    async rollback() {
      calls.push('rollback-old');
      if (rollbackUnknown) throw new Error('synthetic loss of rollback receipt');
      this.aborted = true;
      return {};
    },
  };

  return {
    calls,
    async openWriter() { calls.push('open-old'); return writer; },
    async commitAccountChange() {
      calls.push('commit-account-change');
      revision += 1;
      return changeUnconfirmed ? 'unknown' : 'confirmed';
    },
    async readCommittedWitness() {
      calls.push('read-committed-witness');
      readCount += 1;
      if (readCount === 2 && finalWitnessUnknown) throw new Error('synthetic readback outage');
      return witness;
    },
  };
}

test('SP09 probe confirms conflicts at either write or commit only after a competing change commits', async () => {
  const writeConflict = createSyntheticAdapter({ conflictAt: 'write-control' });
  assert.deepEqual(await probeAccountControlConflict(writeConflict), {
    outcome: 'conflict-confirmed', stage: 'write-control', witness: 'absent',
  });
  assert.deepEqual(writeConflict.calls, ['read-committed-witness', 'open-old', 'read-old-control',
    'commit-account-change', 'write-old-control', 'rollback-old', 'read-committed-witness']);

  const commitConflict = createSyntheticAdapter({ conflictAt: 'commit' });
  assert.deepEqual(await probeAccountControlConflict(commitConflict), {
    outcome: 'conflict-confirmed', stage: 'commit', witness: 'absent',
  });
  assert.deepEqual(commitConflict.calls, ['read-committed-witness', 'open-old', 'read-old-control',
    'commit-account-change', 'write-old-control', 'stage-business', 'commit-old', 'read-committed-witness']);
});

test('SP09 probe detects committed stale writes and leaves lost commit receipts unresolved', async () => {
  const stale = createSyntheticAdapter({ commitUnknown: true, persistWitness: true });
  assert.deepEqual(await probeAccountControlConflict(stale), {
    outcome: 'stale-write-observed', stage: 'commit', witness: 'present',
  });
  const unknown = createSyntheticAdapter({ commitUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(unknown), {
    outcome: 'inconclusive', stage: 'commit', witness: 'absent',
  });
  assert.equal(unknown.calls.filter(call => call === 'commit-old').length, 1);
  assert.equal(unknown.calls.includes('rollback-old'), false);
  const noReadback = createSyntheticAdapter({ conflictAt: 'commit', finalWitnessUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(noReadback), {
    outcome: 'inconclusive', stage: 'commit', witness: 'unknown',
  });
});

test('SP09 probe requires an isolated witness and a confirmed competing transaction', async () => {
  const alreadyExists = createSyntheticAdapter({ initialWitness: 'present' });
  assert.deepEqual(await probeAccountControlConflict(alreadyExists), {
    outcome: 'inconclusive', stage: 'preflight-witness', witness: 'present',
  });
  assert.deepEqual(alreadyExists.calls, ['read-committed-witness']);
  const unconfirmed = createSyntheticAdapter({ changeUnconfirmed: true });
  assert.deepEqual(await probeAccountControlConflict(unconfirmed), {
    outcome: 'inconclusive', stage: 'commit-account-change', witness: 'absent',
  });
  assert.equal(unconfirmed.calls.includes('write-old-control'), false);
  const rollbackUnknown = createSyntheticAdapter({ conflictAt: 'write-control', rollbackUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(rollbackUnknown), {
    outcome: 'inconclusive', stage: 'write-control', witness: 'absent',
  });
});
