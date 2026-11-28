'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const sdkLockPath = path.join(
  root,
  'tools',
  'sp01-storage-probe',
  'cloudfunctions',
  'sp01IdentityProbe',
  'package-lock.json',
);
const requireProbeDependency = createRequire(sdkLockPath);
const { Db } = requireProbeDependency('@cloudbase/database');
const { observeTransactionCommit } = require('./helpers/transaction-commit-observer.cjs');

test('observing a commit records the original conflict before the locked SDK retries', async (context) => {
  const lock = require(sdkLockPath);
  const lockedVersion = lock.packages['node_modules/@cloudbase/database'].version;
  assert.equal(lockedVersion, '1.4.3');
  assert.equal(requireProbeDependency('@cloudbase/database/package.json').version, lockedVersion);

  const originalRequestClass = Db.reqClass;
  const calls = [];
  let sessionSequence = 0;
  let commitSequence = 0;

  class FakeRequest {
    async send(method, parameters) {
      calls.push({ method, parameters });
      if (method === 'database.startTransaction') {
        sessionSequence += 1;
        return { transactionId: `session-${sessionSequence}` };
      }
      if (method === 'database.commitTransaction') {
        commitSequence += 1;
        if (commitSequence === 1) {
          throw { code: 'DATABASE_TRANSACTION_CONFLICT' };
        }
        return { requestId: `commit-${commitSequence}` };
      }
      if (method === 'database.abortTransaction') {
        return { requestId: 'rollback' };
      }
      throw new Error(`Unexpected mocked SDK method: ${method}`);
    }
  }

  Db.reqClass = FakeRequest;
  context.after(() => {
    Db.reqClass = originalRequestClass;
  });

  const database = new Db({});
  const observations = [];
  const sessions = [];
  let callbackSequence = 0;
  const result = await database.runTransaction(async (transaction) => {
    callbackSequence += 1;
    sessions.push(transaction);
    observeTransactionCommit(transaction, {
      wrapperOrdinal: 1,
      callbackOrdinal: callbackSequence,
    }, observations);
    return `callback-${callbackSequence}`;
  }, 1);

  assert.equal(result, 'callback-2');
  assert.deepEqual(sessions.map((session) => Object.hasOwn(session, 'commit')), [false, false]);
  assert.deepEqual(observations, [
    {
      wrapperOrdinal: 1,
      callbackOrdinal: 1,
      outcome: 'rejected',
      errorCode: 'DATABASE_TRANSACTION_CONFLICT',
    },
    {
      wrapperOrdinal: 1,
      callbackOrdinal: 2,
      outcome: 'fulfilled',
    },
  ]);
  assert.deepEqual(calls.map(({ method }) => method), [
    'database.startTransaction',
    'database.commitTransaction',
    'database.startTransaction',
    'database.commitTransaction',
  ]);
});

test('observing a non-conflict commit rejection preserves the original error and SDK rollback path', async (context) => {
  const originalRequestClass = Db.reqClass;
  const calls = [];
  const commitError = { code: 'DATABASE_TIMEOUT', requestId: 'mock-timeout' };

  class FakeRequest {
    async send(method, parameters) {
      calls.push({ method, parameters });
      if (method === 'database.startTransaction') {
        return { transactionId: 'session-timeout' };
      }
      if (method === 'database.commitTransaction') throw commitError;
      if (method === 'database.abortTransaction') return { requestId: 'rollback' };
      throw new Error(`Unexpected mocked SDK method: ${method}`);
    }
  }

  Db.reqClass = FakeRequest;
  context.after(() => {
    Db.reqClass = originalRequestClass;
  });

  const database = new Db({});
  const observations = [];
  await assert.rejects(database.runTransaction(async (transaction) => {
    observeTransactionCommit(transaction, {
      wrapperOrdinal: 1,
      callbackOrdinal: 1,
    }, observations);
    return 'unused';
  }, 1), (error) => {
    assert.strictEqual(error, commitError);
    return true;
  });

  assert.deepEqual(observations, [{
    wrapperOrdinal: 1,
    callbackOrdinal: 1,
    outcome: 'rejected',
    errorCode: 'DATABASE_TIMEOUT',
  }]);
  assert.deepEqual(calls.map(({ method }) => method), [
    'database.startTransaction',
    'database.commitTransaction',
    'database.abortTransaction',
  ]);
});

test('parallel wrappers keep commit observations associated with their own callback attempts', async (context) => {
  const originalRequestClass = Db.reqClass;
  const calls = [];
  let sessionSequence = 0;
  let commitSequence = 0;

  class FakeRequest {
    async send(method, parameters) {
      calls.push({ method, parameters });
      if (method === 'database.startTransaction') {
        sessionSequence += 1;
        return { transactionId: `parallel-session-${sessionSequence}` };
      }
      if (method === 'database.commitTransaction') {
        commitSequence += 1;
        if (commitSequence === 1) {
          throw { code: 'DATABASE_TRANSACTION_CONFLICT' };
        }
        return { requestId: `parallel-commit-${commitSequence}` };
      }
      if (method === 'database.abortTransaction') {
        return { requestId: 'parallel-rollback' };
      }
      throw new Error(`Unexpected mocked SDK method: ${method}`);
    }
  }

  Db.reqClass = FakeRequest;
  context.after(() => {
    Db.reqClass = originalRequestClass;
  });

  const database = new Db({});
  const observations = [];
  const callbackAttempts = new Map([[1, 0], [2, 0]]);
  const run = (wrapperOrdinal) => database.runTransaction(async (transaction) => {
    const callbackOrdinal = callbackAttempts.get(wrapperOrdinal) + 1;
    callbackAttempts.set(wrapperOrdinal, callbackOrdinal);
    observeTransactionCommit(transaction, { wrapperOrdinal, callbackOrdinal }, observations);
    return `wrapper-${wrapperOrdinal}-callback-${callbackOrdinal}`;
  }, 1);

  const results = await Promise.all([run(1), run(2)]);

  assert.deepEqual(results, [
    'wrapper-1-callback-2',
    'wrapper-2-callback-1',
  ]);
  assert.deepEqual(observations.slice().sort((left, right) =>
    left.wrapperOrdinal - right.wrapperOrdinal || left.callbackOrdinal - right.callbackOrdinal), [
    {
      wrapperOrdinal: 1,
      callbackOrdinal: 1,
      outcome: 'rejected',
      errorCode: 'DATABASE_TRANSACTION_CONFLICT',
    },
    {
      wrapperOrdinal: 1,
      callbackOrdinal: 2,
      outcome: 'fulfilled',
    },
    {
      wrapperOrdinal: 2,
      callbackOrdinal: 1,
      outcome: 'fulfilled',
    },
  ]);
  assert.equal(calls.filter(({ method }) => method === 'database.startTransaction').length, 3);
  assert.equal(calls.filter(({ method }) => method === 'database.commitTransaction').length, 3);
  assert.equal(calls.some(({ method }) => method === 'database.abortTransaction'), false);
});
