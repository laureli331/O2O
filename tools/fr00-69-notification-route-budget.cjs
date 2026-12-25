'use strict';
const { calculateWithdrawalNoticeBudget } = require('./fr00-67-withdrawal-notice-budget.cjs');
// One list, two reads and two original-result queries over delivered notices.
function calculateNotificationRouteBudget() {
  const previous = calculateWithdrawalNoticeBudget();
  const list = 14, selectionRead = 11, withdrawalRead = 17, selectionResult = 6, withdrawalResult = 12;
  const invocations = 5, sdk = list + selectionRead + withdrawalRead + selectionResult + withdrawalResult;
  const receipts = 2, cleanup = receipts * 3;
  return { list, selectionRead, withdrawalRead, selectionResult, withdrawalResult, invocations, sdk, receipts, cleanup,
    totalInvocations: previous.invocations + invocations, totalSdk: previous.sdk + sdk,
    conditional: previous.conditional + sdk + cleanup, reserve: previous.reserve + sdk + cleanup };
}
module.exports = { calculateNotificationRouteBudget };
if (require.main === module) console.log(JSON.stringify(calculateNotificationRouteBudget(), null, 2));
