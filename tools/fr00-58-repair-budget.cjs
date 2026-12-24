'use strict';
// Conditional offline model. Counts SDK operations, not billable requests or authorization.
const historical = require('./fr00-53-request-model.cjs');
function selectionCalls(distinctActiveApplicants) {
  if (!Number.isSafeInteger(distinctActiveApplicants) || distinctActiveApplicants < 1) throw Error('invalid-roster');
  return 33 + 2 * (distinctActiveApplicants - 2);
}
function calculate() {
  const calls = { publish: 13, apply: 15, select: selectionCalls(2), query: 5 };
  const rows = historical.calculate().rows.map(({ name, publish, apply, select, query }) => ({ name, publish, apply, select, query,
    sdkCalls: publish * calls.publish + apply * calls.apply + select * calls.select + query * calls.query }));
  const totals = rows.reduce((sum, row) => ({ publish: sum.publish + row.publish, apply: sum.apply + row.apply,
    select: sum.select + row.select, query: sum.query + row.query, sdkCalls: sum.sdkCalls + row.sdkCalls }),
  { publish: 0, apply: 0, select: 0, query: 0, sdkCalls: 0 });
  const businessDocuments = historical.calculate().createdBusinessDocuments + totals.publish * 2;
  const candidateCollections = 11;
  const candidateIndexes = 4;
  const directClientOperations = candidateCollections * 2 * 4;
  const probeOperations = candidateIndexes * 5;
  const cleanupDocuments = businessDocuments + candidateIndexes;
  const cleanupLogicalOperations = cleanupDocuments * 3;
  const duplicatedProbeCleanup = candidateIndexes * 2;
  return { calls, rows, totals, businessDocuments, candidateCollections, candidateIndexes,
    resourceObjectsIfAllNew: candidateCollections + 3 + candidateIndexes, directClientOperations, probeOperations,
    cleanupDocuments, cleanupLogicalOperations, duplicatedProbeCleanup,
    conditionalLogicalOperations: totals.sdkCalls + directClientOperations + probeOperations + cleanupLogicalOperations - duplicatedProbeCleanup };
}
module.exports = { selectionCalls, calculate };
if (require.main === module) console.log(JSON.stringify(calculate(), null, 2));
