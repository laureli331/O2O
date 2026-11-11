const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

test('SP08 TX/BI source map covers the backend contract without claiming physical proof', () => {
  const mapping = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-tx-bi-source-mapping-20261111.json'), 'utf8'));
  const contract = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'backend-architecture-contract-20261103.json'), 'utf8'));
  const markdown = fs.readFileSync(path.join(root, 'docs', 'sp08-tx-bi-source-mapping-20261111.md'), 'utf8');

  assert.equal(mapping.taskId, 'SP08');
  assert.equal(mapping.status, 'contract-indexed-physical-mapping-open');
  assert.equal(mapping.productAcceptancePassed, false);
  assert.equal(mapping.cloudMutationsPerformed, false);
  assert.deepEqual(mapping.transactions.map((entry) => entry.id), contract.transactions.map((entry) => entry.id));
  assert.deepEqual(mapping.invariants.map((entry) => entry.id), contract.invariants.map((entry) => entry.id));
  assert.ok(mapping.transactions.every((entry) => (
    entry.physicalMappingStatus === 'not-mapped'
    && entry.physicalReadWriteSet === null
    && entry.productResult === 'not-executed'
  )));
  assert.ok(mapping.invariants.every((entry) => (
    entry.physicalMappingStatus === 'not-mapped'
    && entry.physicalConstraint === null
    && entry.productResult === 'not-executed'
  )));

  const tx01 = mapping.transactions.find((entry) => entry.id === 'TX01');
  const bi01 = mapping.invariants.find((entry) => entry.id === 'BI01');
  assert.match(tx01.limitation, /F09-specific.*does not map TX01/);
  assert.match(bi01.limitation, /F09-specific.*does not prove BI01/);
  assert.match(markdown, /does not define physical collections, fields, indexes, SDK calls, or transaction read\/write sets/i);
  assert.match(markdown, /A3-03 remains HOLD/);

  for (const evidence of mapping.localCodeEvidence) {
    assert.ok(fs.existsSync(path.join(root, evidence.path)), `missing evidence source: ${evidence.path}`);
  }
});
