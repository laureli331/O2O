'use strict';
// Conditional logical operations, not network limits or cloud authorization.
const { calculateRepairIdentityBudget } = require('./fr00-64-repair-budget.cjs');
const historical = require('./fr00-59-repair-budget.cjs').calculate();

function calculateSelectionVersionBudget() {
  const previous = calculateRepairIdentityBudget();
  // One extra application revision read immediately before the selection write.
  // Count even rejected selections as if they reached that read.
  const baseExtra = historical.totals.select;
  const warmExtra = 3;
  return { baseExtra, warmExtra, sdk: previous.sdk + baseExtra,
    conditional: previous.conditional + baseExtra, reserve: previous.reserve + baseExtra,
    invocations: previous.extendedInvocations, extendedSdk: previous.extendedSdk + baseExtra + warmExtra,
    extendedConditional: previous.extendedConditional + baseExtra + warmExtra,
    extendedReserve: previous.extendedReserve + baseExtra + warmExtra };
}
module.exports = { calculateSelectionVersionBudget };
if (require.main === module) console.log(JSON.stringify(calculateSelectionVersionBudget(), null, 2));
