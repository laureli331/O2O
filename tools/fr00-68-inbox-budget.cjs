'use strict';
const { calculateWithdrawalNoticeBudget } = require('./fr00-67-withdrawal-notice-budget.cjs');

// Conditional local model, with already-delivered notices and no retries.
function calculateInboxBudget() {
  const previous = calculateWithdrawalNoticeBudget();
  const list = 14, selectionRead = 11, withdrawalRead = 17, recovery = 4;
  const invocations = 5, sdk = list + selectionRead + withdrawalRead + 2 * recovery;
  const receipts = 2, cleanup = receipts * 3;
  return { list, selectionRead, withdrawalRead, recovery, invocations, sdk, receipts, cleanup,
    totalInvocations: previous.invocations + invocations, totalSdk: previous.sdk + sdk,
    conditional: previous.conditional + sdk + cleanup, reserve: previous.reserve + sdk + cleanup };
}
module.exports = { calculateInboxBudget };
if (require.main === module) console.log(JSON.stringify(calculateInboxBudget(), null, 2));
