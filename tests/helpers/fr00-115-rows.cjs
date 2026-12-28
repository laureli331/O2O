'use strict';

const assert = require('node:assert/strict');
const { rowGuard: createGuard } = require('../../tools/fr00-25-release/single-trade-rows.cjs');

// Retain wire-format tests for the SDK independently of the candidate transaction boundary.
function rowGuard(config) {
  const guard = createGuard(config);
  async function dispatch(entry, params, send) {
    guard.check(entry, () => {
      assert.equal(typeof send, 'function');
      const { action, collectionName: name, data, query, upsert } = params;
      if (action === 'database.insertDocument') {
        assert.ok(Array.isArray(data) && data.length === 1 && upsert === undefined, 'single insert only');
        guard.insert(entry, name, JSON.parse(data[0]));
      } else if (action === 'database.modifyDocument') {
        const filter = JSON.parse(query);
        assert.deepEqual(Object.keys(filter), ['_id']);
        assert.equal(upsert, false);
        guard.update(entry, name, filter._id);
      } else {
        assert.ok(['database.getDocument', 'database.startTransaction', 'database.commitTransaction',
          'database.abortTransaction'].includes(action), 'action denied');
      }
    });
    return send();
  }
  return { ...guard, dispatch };
}

module.exports = { rowGuard };
