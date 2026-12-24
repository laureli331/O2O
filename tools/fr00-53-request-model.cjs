'use strict';

// Conditional local model, not a CloudBase request or billing limit.
const sdkCalls = Object.freeze({ publish: 11, apply: 13, select: 26, query: 5 });
const phases = Object.freeze([
  { name: '基础', publish: 1, apply: 1, select: 1, query: 1 },
  { name: '双顺序', publish: 2, apply: 4, select: 4, query: 8 },
  { name: '跨轮', publish: 0, apply: 1, select: 1, query: 2 },
  { name: '负例预留', publish: 0, apply: 0, select: 2, query: 2 },
]);

function calculate() {
  const rows = phases.map((phase) => ({
    ...phase,
    sdkCalls: Object.keys(sdkCalls).reduce((sum, key) => sum + phase[key] * sdkCalls[key], 0),
  }));
  const totals = rows.reduce((sum, row) => {
    for (const key of [...Object.keys(sdkCalls), 'sdkCalls']) sum[key] += row[key];
    return sum;
  }, { publish: 0, apply: 0, select: 0, query: 0, sdkCalls: 0 });
  const createdBusinessDocuments = totals.publish * 3 + totals.apply * 3 + (totals.select - 2) * 7;
  return { rows, totals, createdBusinessDocuments };
}

module.exports = { sdkCalls, calculate };
if (require.main === module) console.log(JSON.stringify(calculate(), null, 2));
