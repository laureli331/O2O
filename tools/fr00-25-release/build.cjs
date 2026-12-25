'use strict';

const { createHash } = require('node:crypto');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { buildSync } = require('esbuild');
const { dependencies } = require('../../apps/cloud-functions/package.json');
const budget = require('./budget.cjs');
const { calculateCandidateBudget } = require('../fr00-62-candidate-budget.cjs');
const { calculateWithdrawalNoticeBudget } = require('../fr00-67-withdrawal-notice-budget.cjs');
const { calculateInboxBudget } = require('../fr00-68-inbox-budget.cjs');
const { calculateNotificationRouteBudget } = require('../fr00-69-notification-route-budget.cjs');
const { calculateApiGatewayBudget } = require('../fr00-70-api-gateway-budget.cjs');

const outputRoot = resolve(__dirname, '../../.local/fr00-25-release');
const targets = [
  ['fr00Tx02Submit25', "export const bindLocalRuntime = bindSelectionCandidate.bind(undefined, 'submit');"],
  ['fr00Tx02Query25', "export const bindLocalRuntime = bindSelectionCandidate.bind(undefined, 'query');"],
  ['fr00Tx02Notice25', 'export const bindLocalRuntime = bindNoticeCandidate;'],
  ['fr00Tx02Write29', 'export const bindLocalRuntime = bindWriteCandidate;'],
  ['fr00Tx02WriteQuery62', 'export const bindLocalRuntime = bindWriteQueryCandidate;'],
  ['fr00Tx02WithdrawNotice67', "export const bindLocalRuntime = bindWithdrawalNoticeCandidate.bind(undefined, 'consume');"],
  ['fr00Tx02WithdrawNoticeQuery67', "export const bindLocalRuntime = bindWithdrawalNoticeCandidate.bind(undefined, 'query');"],
  ['fr00Tx02WithdrawNoticeRead67', 'export const bindLocalRuntime = bindWithdrawalNoticeReadCandidate;'],
  ['fr00InboxList68', "export const bindLocalRuntime = bindInboxCandidate.bind(undefined, 'list');"],
  ['fr00InboxRead68', "export const bindLocalRuntime = bindInboxCandidate.bind(undefined, 'read');"],
  ['fr00InboxReadQuery68', "export const bindLocalRuntime = bindInboxCandidate.bind(undefined, 'query');"],
  ['fr00NotificationRouter69', 'export const bindLocalRuntime = bindNotificationRouterCandidate;'],
  ['fr00ApiGateway70', 'export const bindLocalRuntime = bindApiGatewayCandidate;'],
  ['fr00RepairApiGateway71', 'export const bindLocalRuntime = bindRepairApiGatewayCandidate;'],
];

function buildCandidatePackages(parentDirectory = outputRoot) {
  mkdirSync(parentDirectory, { recursive: true });
  const directory = mkdtempSync(join(parentDirectory, 'candidate-'));
  const packages = targets.map(([name, binding]) => {
    const targetDirectory = join(directory, name);
    mkdirSync(targetDirectory);
    const content = buildSync({
      stdin: { resolveDir: __dirname, contents: `
        import { bindSelectionCandidate, bindNoticeCandidate, bindWriteCandidate, bindWriteQueryCandidate,
          bindWithdrawalNoticeCandidate, bindWithdrawalNoticeReadCandidate, bindInboxCandidate, bindNotificationRouterCandidate,
          bindApiGatewayCandidate, bindRepairApiGatewayCandidate } from './candidate.ts';
        export { main } from './candidate.ts';
        ${binding}
      ` },
      bundle: true, platform: 'node', target: 'node20', format: 'cjs', write: false,
    }).outputFiles[0].contents;
    const packageJson = JSON.stringify({
      name: name.toLowerCase(), private: true, main: 'index.js', engines: { node: '>=20.19.0 <21' },
      dependencies: { '@cloudbase/node-sdk': dependencies['@cloudbase/node-sdk'] },
    }, null, 2) + '\n';
    writeFileSync(join(targetDirectory, 'index.js'), content, { flag: 'wx' });
    writeFileSync(join(targetDirectory, 'package.json'), packageJson, { flag: 'wx' });
    return { name, files: { 'index.js': digest(content), 'package.json': digest(packageJson) } };
  });
  writeFileSync(join(directory, 'candidate-manifest.json'), JSON.stringify({
    deployable: false, cloudOperationsAuthorized: false, main: 'denies-without-a-verified-runtime-binding', packages,
    budget, budgetScope: 'historical-FR00-25-only', candidateBudget: calculateCandidateBudget(),
    candidateBudgetScope: 'historical-FR00-62-only', withdrawalNoticeBudget: calculateWithdrawalNoticeBudget(),
    withdrawalNoticeBudgetScope: 'historical-FR00-67-only', inboxBudget: calculateInboxBudget(),
    inboxBudgetScope: 'historical-FR00-68-only', notificationRouteBudget: calculateNotificationRouteBudget(),
    apiGatewayBudget: calculateApiGatewayBudget(),
  }, null, 2) + '\n', { flag: 'wx' });
  return directory;
}

function digest(content) {
  return createHash('sha256').update(content).digest('hex');
}

if (require.main === module) console.log(buildCandidatePackages());
module.exports = { buildCandidatePackages };
