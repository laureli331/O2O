const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const handoffPath = path.join(root, 'docs', 'project-handoff-20261117.md');

test('project handoff records current stage, target environment, and open gates', () => {
  const handoff = fs.readFileSync(handoffPath, 'utf8');

  assert.match(handoff, /SP08：`in-progress`/);
  assert.match(handoff, /A3-03：`HOLD`/);
  assert.match(handoff, /SP09：`planned`/);
  assert.match(handoff, /productAcceptancePassed=false/);
  assert.match(handoff, /cloud1-d2gjahlq39bf141c7/);
  assert.match(handoff, /4fc1d42feb98d485c92c4f3e8211f64ffa348b5d/);
  assert.match(handoff, /指定 harness 来源证明/);
  assert.match(handoff, /不能给出完整新路径上界/);
  assert.match(handoff, /Function URL.*本地/s);
  assert.match(handoff, /入口本身没有身份认证/);
  assert.match(handoff, /未操作 CloudBase/);
});

test('project handoff points to the governing plan, quality contract, and detailed records', () => {
  const handoff = fs.readFileSync(handoffPath, 'utf8');
  const references = [
    'docs/v1-executable-development-plan-20261027.md',
    'docs/v1-quality-acceptance-20261027.md',
    'docs/sp08-a3-03-cloudbase-isolated-validation-plan-20261108.md',
    'docs/sp08-a3-03-invocation-source-progress-20261110.md',
    'docs/sp08-data-request-contract-progress-20261105.md',
  ];

  for (const reference of references) {
    assert.ok(fs.existsSync(path.join(root, reference)), `missing referenced file: ${reference}`);
    assert.ok(handoff.includes(reference), `handoff does not reference: ${reference}`);
  }
});
