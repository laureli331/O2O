'use strict';

// Conditional logical model only. No cloud calls, retries, or authorization.
const historical = require('./fr00-59-repair-budget.cjs').calculate();
const candidate = require('./fr00-62-candidate-budget.cjs').calculateCandidateBudget();

function calculateRepairIdentityBudget() {
  const applicationReadsAndCreates = historical.totals.apply * 2;
  const selectionRevisionReads = historical.totals.select;
  const sdk = historical.totals.sdk + applicationReadsAndCreates + selectionRevisionReads;
  const documents = historical.businessDocuments + 6;
  const reserveDocuments = historical.reserveDocuments + 6;
  const direct = 12 * 2 * 4;
  const probes = 6 * 5;
  const overlap = 6 * 2;
  const cleanup = (documents + 6) * 3;
  const reserveCleanup = (reserveDocuments + 6) * 3;
  const warmIncrement = 3 * (2 + 1);
  const extendedSdk = candidate.sdk + applicationReadsAndCreates + selectionRevisionReads + warmIncrement;
  return { sdk, documents, reserveDocuments, direct, probes, overlap, cleanup, reserveCleanup,
    conditional: sdk + direct + probes + cleanup - overlap,
    reserve: sdk + direct + probes + reserveCleanup - overlap,
    extendedInvocations: candidate.invocations, extendedSdk,
    extendedConditional: extendedSdk + direct + probes + cleanup - overlap,
    extendedReserve: extendedSdk + direct + probes + reserveCleanup - overlap };
}

module.exports = { calculateRepairIdentityBudget };
if (require.main === module) console.log(JSON.stringify(calculateRepairIdentityBudget(), null, 2));
