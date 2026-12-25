'use strict';
// Conditional local model. Real retries, network requests and delivery are excluded.
const { calculateSelectionVersionBudget } = require('./fr00-65-selection-version-budget.cjs');
function calculateWithdrawalBudget() {
  const previous = calculateSelectionVersionBudget();
  const withdraw = 16, query = 4, documents = 3, cleanup = documents * 3;
  const extra = withdraw + query + cleanup;
  return { withdraw, query, documents, cleanup, baseSdk: previous.sdk + withdraw + query,
    conditional: previous.conditional + extra, reserve: previous.reserve + extra,
    invocations: previous.invocations + 2, extendedSdk: previous.extendedSdk + withdraw + query,
    extendedConditional: previous.extendedConditional + extra, extendedReserve: previous.extendedReserve + extra,
    withReapplySdk: previous.extendedSdk + withdraw + query + 17 + 4,
    withReapplyConditional: previous.extendedConditional + extra + 17 + 4 + 3 * 3 };
}
module.exports = { calculateWithdrawalBudget };
if (require.main === module) console.log(JSON.stringify(calculateWithdrawalBudget(), null, 2));
