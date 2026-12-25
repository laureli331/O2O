'use strict';
const { calculateNotificationRouteBudget } = require('./fr00-69-notification-route-budget.cjs');
// Local transport registration adds no SDK operations to the same test scenario.
function calculateApiGatewayBudget() {
  const previous = calculateNotificationRouteBudget();
  return { addedPackages: 1, addedSdk: 0, invocations: previous.totalInvocations, sdk: previous.totalSdk,
    conditional: previous.conditional, reserve: previous.reserve };
}
module.exports = { calculateApiGatewayBudget };
if (require.main === module) console.log(JSON.stringify(calculateApiGatewayBudget(), null, 2));
