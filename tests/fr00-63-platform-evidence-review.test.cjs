'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const docs = join(__dirname, '..', 'docs');
const docName = 'fr00-63-platform-evidence-review.md';

test('FR00-63 records platform evidence and unresolved business uniqueness', () => {
  const doc = readFileSync(join(docs, docName), 'utf8');
  for (const term of ['10 个集合', '33 条索引', '新建角色按钮禁用', '3.18.7', 'roundId+applicantId',
    'roundId+applicantAccountId', 'DescribeTable', 'DescribeResourcePermission', 'RequestId',
    'fr00Tx02WriteQuery62', '禁止启动', 'HOLD', '12/31', '回调']) assert.ok(doc.includes(term), term);
  assert.match(readFileSync(join(docs, 'first-release-plan-20261123.md'), 'utf8'),
    /FR00-63[\s\S]*?fr00-63-platform-evidence-review\.md/);
});

test('FR00-63 local evidence links resolve', () => {
  const doc = readFileSync(join(docs, docName), 'utf8');
  const links = [...doc.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  for (const link of links.filter((value) => !/^https?:/.test(value))) {
    assert.ok(existsSync(resolve(docs, link.split('#')[0])), link);
  }
});
