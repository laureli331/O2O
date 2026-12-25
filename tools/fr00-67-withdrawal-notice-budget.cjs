'use strict';
// Conditional SDK model only. No network, retries or cloud authorization.
const { calculateWithdrawalBudget } = require('./fr00-66-withdrawal-budget.cjs');
function calculateWithdrawalNoticeBudget() {
  const previous = calculateWithdrawalBudget();
  const consume = 12, eventQuery = 9, ownerRead = 11, noticeDocuments = 1, cleanup = 3;
  const sdk = consume + eventQuery + ownerRead;
  return { consume, eventQuery, ownerRead, noticeDocuments, cleanup,
    invocations: previous.invocations + 3, sdk: previous.extendedSdk + sdk,
    conditional: previous.extendedConditional + sdk + cleanup,
    reserve: previous.extendedReserve + sdk + cleanup };
}
module.exports = { calculateWithdrawalNoticeBudget };
if (require.main === module) console.log(JSON.stringify(calculateWithdrawalNoticeBudget(), null, 2));
