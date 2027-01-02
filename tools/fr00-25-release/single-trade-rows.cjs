'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { insertLimits } = require('../fr00-115-repair-budget.cjs');

// Synthetic requester only. Bind one fixed manifest before any business invocation.
function rowGuard({ manifest, fixtures, receiptId, mapping, names, sha256 }) {
  const { requestId, tradeId, feeId, applicantId, publisherId, decisionDigest } = manifest;
  assert.ok(typeof decisionDigest === 'string' && /^[a-f0-9]{64}$/.test(decisionDigest), 'invalid decision digest');
  assert.ok([requestId, tradeId, feeId, applicantId, publisherId].every(value =>
    typeof value === 'string' && value.length), 'missing manifest');
  assert.ok(!['B1', 'B2', 'B3'].includes(requestId), 'reserved request');
  const { admissions, commissions } = mapping;
  const { outbox, idempotency, controls, trades, settlements, fees, decisionFacts, stages, proposalFacts, order, stageId, baseFeeId } = names;
  const parties = [applicantId, publisherId];
  const key = (name, id) => {
    assert.ok([name, id].every(value => typeof value === 'string' && value.length && !value.includes('/')), 'invalid row key');
    return name + '/' + id;
  };
  const stable = (namespace, ...parts) => 'sel_' + namespace + '_' + sha256(JSON.stringify([namespace, 1, ...parts]));
  const inserts = new Map([
    [key(admissions, receiptId), { entry: requestId }],
    [key(idempotency, receiptId), { entry: requestId }],
    [key(commissions, tradeId), { entry: 'B3' }],
  ]);
  for (const recipientId of parties) {
    const eventKey = stable('repair-fee', tradeId, receiptId, 'fee-approved', recipientId);
    const id = stable('outbox', eventKey, recipientId, 'in-app');
    inserts.set(key(outbox, id), { entry: requestId, recipientId, eventKey });
  }
  assert.ok(Array.isArray(fixtures) && fixtures.length === 20);
  for (const row of fixtures) {
    assert.equal(typeof row, 'string');
    assert.equal(row.split('/').length, 2);
    key(...row.split('/'));
  }
  const initial = new Set(fixtures);
  assert.equal(initial.size, 20);
  assert.equal(inserts.size, insertLimits.confirmation + insertLimits.commission);
  assert.equal([...inserts.values()].filter(rule => rule.entry === requestId).length, insertLimits.confirmation);
  for (const row of inserts.keys()) assert.ok(!initial.has(row), 'existing insert key');
  const shared = [key(trades, tradeId), key(settlements, tradeId), ...parties.map(id => key(controls, id))];
  const updates = new Map([
    [requestId, new Set([...shared, key(fees, feeId), key(fees, baseFeeId), key(decisionFacts, feeId), key(stages, stageId),
      key(proposalFacts, tradeId), key(order, tradeId), key(admissions, receiptId)])],
    ['B3', new Set(shared)],
  ]);
  for (const row of updates.get(requestId)) assert.ok(initial.has(row) || inserts.has(row), 'unlisted update key');
  const attempted = new Set();
  let stopped = false;
  function check(entry, validate) {
    assert.ok(!stopped, 'row guard stopped');
    try {
      assert.ok(entry && entry.tradeId === tradeId, 'missing scope');
      assert.ok(entry.kind === 'read' || (entry.kind === 'mutation' && [requestId, 'B1', 'B2', 'B3'].includes(entry.id)),
        'unknown entry');
      validate();
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  function insert(entry, name, row) {
    check(entry, () => {
      assert.ok(row && typeof row === 'object' && !Array.isArray(row) && Object.hasOwn(row, '_id'), 'single insert only');
      const target = key(name, row._id);
      const rule = inserts.get(target);
      assert.ok(entry.kind === 'mutation' && rule?.entry === entry.id && !attempted.has(target), 'insert denied');
      if (rule.recipientId) {
        assert.deepEqual([row.tradeId, row.feeId, row.requestId, row.receiptId, row.recipientId, row.eventKey, row.result],
          [tradeId, feeId, requestId, receiptId, rule.recipientId, rule.eventKey, 'fee-approved']);
      }
      // Debit before dispatch. A transport failure or rollback never returns the slot.
      attempted.add(target);
    });
  }
  function update(entry, name, id) {
    check(entry, () => {
      assert.ok(entry.kind === 'mutation' && updates.get(entry.id)?.has(key(name, id)), 'update denied');
    });
  }
  const approved = new Set([...initial, ...inserts.keys()]);
  const digest = createHash('sha256').update(JSON.stringify([requestId, tradeId, feeId, applicantId, publisherId,
    manifest.operationKey, decisionDigest, [...initial].sort(), [...inserts], [...updates].map(([id, keys]) => [id, [...keys]])])).digest('hex');
  function assertCleanupKeys(actual, attempts = [...attempted]) {
    try {
      assert.ok(!stopped && attempts.length === inserts.size, 'incomplete row manifest');
      assert.deepEqual(new Set(attempts), new Set(inserts.keys()), 'insert mismatch');
      assert.ok(Array.isArray(actual));
      assert.equal(actual.length, approved.size, 'row count mismatch');
      assert.deepEqual(new Set(actual), approved, 'row key mismatch');
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  return { requestId, digest, check, insert, update, attempted: () => new Set(attempted), approved: () => new Set(approved), assertCleanupKeys };
}

module.exports = { rowGuard };
