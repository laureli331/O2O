'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const reportPath = path.resolve(
  __dirname,
  '..',
  'docs',
  'sp08-a2-r-f-r-final-review-20261107.md',
);

test('A2 approval records a conditional baseline while preserving open gates', () => {
  const report = fs.readFileSync(reportPath, 'utf8');
  const approvalStart = report.indexOf('## 9. 用户确认记录（2026-11-10）');

  assert.notEqual(approvalStart, -1, 'dated user approval record must exist');

  const approval = report.slice(approvalStart);
  assert.match(approval, /确认本报告第 3 节作为\*\*条件性 A2 设计基线\*\*/);
  assert.match(approval, /第 3\.1 节的有限待决事项继续开放/);
  assert.match(approval, /A3-03.*HOLD/);
  assert.match(approval, /不授权.*A3-03.*云端实测/);
  assert.match(approval, /SP08.*in-progress/);
  assert.match(approval, /SP09.*planned/);
  assert.match(approval, /productAcceptancePassed=false/);
  assert.match(approval, /cloudMutationsPerformed=false/);
});
