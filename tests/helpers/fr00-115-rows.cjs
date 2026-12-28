'use strict';

const assert = require('node:assert/strict');
const { insertLimits } = require('../../tools/fr00-115-repair-budget.cjs');

// Synthetic requester only. Bind one fixed manifest before any business invocation.
function rowGuard({ manifest, fixtures, receiptId, mapping, names, sha256 }) {
  const { requestId, tradeId, feeId, applicantId, publisherId } = manifest;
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
  async function dispatch(entry, params, send) {
    assert.ok(!stopped, 'row guard stopped');
    try {
      assert.ok(entry && entry.tradeId === tradeId && typeof send === 'function', 'missing scope');
      assert.ok(entry.kind === 'read' || (entry.kind === 'mutation' && [requestId, 'B1', 'B2', 'B3'].includes(entry.id)),
        'unknown entry');
      const { action, collectionName: name, data, query, upsert } = params;
      if (action === 'database.insertDocument') {
        assert.ok(Array.isArray(data) && data.length === 1 && upsert === undefined, 'single insert only');
        const row = JSON.parse(data[0]);
        const target = key(name, row._id);
        const rule = inserts.get(target);
        assert.ok(entry.kind === 'mutation' && rule?.entry === entry.id && !attempted.has(target), 'insert denied');
        if (rule.recipientId) {
          assert.deepEqual([row.tradeId, row.feeId, row.requestId, row.receiptId, row.recipientId, row.eventKey, row.result],
            [tradeId, feeId, requestId, receiptId, rule.recipientId, rule.eventKey, 'fee-approved']);
        }
        // Debit before dispatch. A transport failure or rollback never returns the slot.
        attempted.add(target);
      } else if (action === 'database.modifyDocument') {
        const filter = JSON.parse(query);
        assert.deepEqual(Object.keys(filter), ['_id']);
        assert.ok(upsert === false && entry.kind === 'mutation' && updates.get(entry.id)?.has(key(name, filter._id)), 'update denied');
      } else {
        assert.ok(['database.getDocument', 'database.startTransaction', 'database.commitTransaction',
          'database.abortTransaction'].includes(action), 'action denied');
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
    // The ledger handles transport uncertainty and permits only the original readback.
    return send();
  }
  const approved = new Set([...initial, ...inserts.keys()]);
  function assertCleanupKeys(actual) {
    try {
      assert.ok(!stopped && attempted.size === inserts.size, 'incomplete row manifest');
      assert.equal(actual.length, approved.size, 'row count mismatch');
      assert.deepEqual(new Set(actual), approved, 'row key mismatch');
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  return { dispatch, attempted: () => new Set(attempted), approved: () => new Set(approved), assertCleanupKeys };
}

module.exports = { rowGuard };
