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

test('project handoff records the bounded Node download result and cleanup evidence', () => {
  const handoff = fs.readFileSync(handoffPath, 'utf8');

  assert.match(handoff, /SP08\/A3-03「上海无公网 CVM 下载 Node 并校验与回收」/);
  assert.match(handoff, /ins-f5c90v0h/);
  assert.match(handoff, /命令成功.*ExitCode `0`/);
  assert.match(handoff, /2026-11-23 19:12:13（Asia\/Shanghai）/);
  assert.match(handoff, /没有单独显示 TAT invocation\/task ID/);
  assert.match(handoff, /169\.254\.0\.3/);
  assert.match(handoff, /`32064292` 字节/);
  assert.match(handoff, /4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb/);
  assert.match(handoff, /上海云硬盘库存为 0/);
  assert.match(handoff, /撤回本次添加的 5 条出站规则/);
  assert.match(handoff, /本轮未读取账单，尚未结算/);
  assert.match(handoff, /上游签名未验证/);
  assert.match(handoff, /SP08-A3-03 `HOLD`/);
});

test('project handoff separates verified Node signature evidence from the unfinished digest check', () => {
  const handoff = fs.readFileSync(handoffPath, 'utf8');

  assert.match(handoff, /workflow run `45170319648`/);
  assert.match(handoff, /Good signature/);
  assert.match(handoff, /5BE8A3F6C8A5C01D106C0AD820B1A390B168D356/);
  assert.match(handoff, /唯一归档摘要比较没有运行/);
  assert.match(handoff, /REST tree SHA `c5acf166384a07e0293dbc0ca1f01da9dc227626`/);
  assert.match(handoff, /返回commit SHA `fa45cf97df773e2e2453911e0daea77ce8205be1`，与本地d2 SHA不同/);
  assert.match(handoff, /验签run：`45173961060`/);
  assert.match(handoff, /conclusion `success`/);
  assert.match(handoff, /Signature valid; signed manifest matches the recorded archive SHA-256/);
  assert.match(handoff, /SHA-256 为 `4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb`/);
  assert.match(handoff, /保持A3-03 `HOLD`/);
});
