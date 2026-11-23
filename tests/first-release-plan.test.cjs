const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const plan = readJson('docs/first-release-plan-20261123.json');
const original = readJson(plan.originalPlan);

test('first release references existing cards in an executable dependency order', () => {
  const originalIds = new Set(original.tasks.map((task) => task.id));
  const visited = new Set();
  for (const task of plan.tasks) {
    assert.ok(!visited.has(task.id), `duplicate task ${task.id}`);
    assert.equal(task.status, 'planned');
    assert.ok(task.sourceCards.length > 0);
    for (const source of task.sourceCards) assert.ok(originalIds.has(source), source);
    for (const dependency of task.dependsOn) assert.ok(visited.has(dependency), dependency);
    visited.add(task.id);
  }
  assert.equal(visited.size, 8);
  assert.ok(fs.existsSync(path.join(root, plan.qualityContract)));
});

test('paid resident commission retains payment and correction before integration', () => {
  assert.equal(plan.residentCommission, 'existing-rules');
  const foundation = plan.tasks.find((task) => task.id === 'FR01');
  const billing = plan.tasks.find((task) => task.id === 'FR04');
  const integration = plan.tasks.find((task) => task.id === 'FR06');
  assert.ok(foundation.sourceCards.includes('SP13'));
  assert.deepEqual(billing.sourceCards, ['SP29', 'SP30']);
  assert.ok(integration.dependsOn.includes(billing.id));
  assert.ok(integration.dependsOn.includes('FR05'));
});

test('confirmed phased scope keeps full product acceptance open and documents navigation', () => {
  assert.deepEqual(plan.includedBusinesses, ['repair', 'errand']);
  assert.equal(plan.merchantMode, 'free-trial-basic-display');
  assert.equal(plan.productAcceptancePassed, false);
  assert.equal(plan.targetIsCommitment, false);
  assert.equal(plan.executionModel, 'gpt-6-luna');
  for (const item of ['secondhand', 'other-services', 'ai', 'coupons', 'merchant-paid-membership', 'banner-production', 'advertising', 'advanced-analytics']) {
    assert.ok(plan.deferred.includes(item), item);
  }
  const navigation = fs.readFileSync(path.join(root, 'docs/v1-executable-development-plan-20261027.md'), 'utf8');
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.ok(navigation.includes('first-release-plan-20261123.md'));
  for (const task of plan.tasks) assert.ok(document.includes(task.id), task.id);
  assert.ok(document.includes('A3-03保持HOLD'));
  assert.ok(document.includes('连续14天稳定观察'));
});
