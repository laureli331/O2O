'use strict';
// Offline trusted facts only. These IDs are not deployed collection or account identifiers.
const collections = { revisions: 'synthetic_repair_revisions', rounds: 'synthetic_repair_rounds',
  applicationRevisions: 'synthetic_repair_application_revisions' };
async function resolvePublicationFacts(_tx, _accountId, plan) {
  const communityId = new Map([['幸福社区', 'community-1']]).get(plan.publicText.community);
  const categoryId = new Map([['家电', 'category-1']]).get(plan.command.payload.repairCategory);
  if (!communityId || !categoryId || plan.imageAssetIds.some((id) => id !== 'asset-a')) return null;
  return { communityId, categoryId, approvedImageIds: [...plan.imageAssetIds], reviewState: 'approved' };
}
module.exports = { collections, resolvePublicationFacts };
