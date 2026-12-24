'use strict';
// Conditional acceptance model, not a deployment, billing limit or product policy.
const phases = [
  { name: '基础', publish: 1, apply: 1, select: 1, selectQuery: 1, publishQuery: 1, applyQuery: 1, detail: 1, privateAllow: 0, privateDeny: 0, reopenFixture: 0, successes: 1 },
  { name: '双顺序', publish: 2, apply: 4, select: 4, selectQuery: 8, publishQuery: 2, applyQuery: 4, detail: 2, privateAllow: 0, privateDeny: 0, reopenFixture: 0, successes: 2 },
  { name: '跨轮', publish: 0, apply: 1, select: 1, selectQuery: 2, publishQuery: 0, applyQuery: 1, detail: 0, privateAllow: 2, privateDeny: 2, reopenFixture: 1, successes: 1 },
  { name: '负例', publish: 0, apply: 1, select: 2, selectQuery: 2, publishQuery: 0, applyQuery: 1, detail: 0, privateAllow: 0, privateDeny: 0, reopenFixture: 0, successes: 0 },
];
const sdkPerPath = { publish: 13, apply: 15, select: 34, selectQuery: 5, publishQuery: 4, applyQuery: 4,
  detail: 5, privateAllow: 6, privateDeny: 5, reopenFixture: 10 };
function calculate() {
  const rows = phases.map((phase) => ({ ...phase, sdk: Object.entries(sdkPerPath).reduce((n, [key, cost]) => n + phase[key] * cost, 0) }));
  const totals = rows.reduce((sum, row) => {
    for (const key of [...Object.keys(sdkPerPath), 'successes', 'sdk']) sum[key] = (sum[key] ?? 0) + row[key];
    return sum;
  }, {});
  const invocations = totals.publish + totals.apply + totals.select + totals.selectQuery + totals.publishQuery + totals.applyQuery
    + totals.detail + totals.privateAllow + totals.privateDeny;
  const reserveDocuments = totals.publish * 5 + (totals.apply - 1) * 3 + totals.successes * 7 + totals.reopenFixture * 3;
  // Base and reopened rounds each have one applicant, so each produces one fewer outbox record.
  const businessDocuments = reserveDocuments - 2;
  const cleanup = (businessDocuments + 4) * 3;
  return { rows, totals, invocations, businessDocuments, reserveDocuments, direct: 88, probes: 20, cleanup,
    reserveCleanup: (reserveDocuments + 4) * 3, overlap: 8,
    conditionalOperations: totals.sdk + 88 + 20 + cleanup - 8,
    reserveOperations: totals.sdk + 88 + 20 + (reserveDocuments + 4) * 3 - 8 };
}
module.exports = { sdkPerPath, calculate };
if (require.main === module) console.log(JSON.stringify(calculate(), null, 2));
