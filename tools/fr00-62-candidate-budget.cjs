'use strict';
// Conditional comparison only. No cloud calls or authorization.
const { calculateTrustBudget } = require('./fr00-60-trust-budget.cjs');
function calculateCandidateBudget() {
  const previous = calculateTrustBudget();
  const additionalRoutes = 1;
  const denials = additionalRoutes * 7;
  const warm = additionalRoutes * 3;
  // Original-key read: start, binding read, receipt read, commit.
  const warmSdk = warm * 4;
  return { routes: 4, packages: 5, denials, warm, invocations: previous.invocations + denials + warm,
    sdk: previous.sdk + warmSdk, expectedOperations: previous.expectedOperations + warmSdk,
    reserveOperations: previous.reserveOperations + warmSdk };
}
module.exports = { calculateCandidateBudget };
if (require.main === module) console.log(JSON.stringify(calculateCandidateBudget(), null, 2));
