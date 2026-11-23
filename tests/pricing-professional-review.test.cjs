const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const document = read('docs/pricing-professional-review-20261123.md');

test('review commission table agrees with confirmed rates and caps', () => {
  const source = JSON.parse(read('docs/v1-pricing-budget-confirmed-20261018.json'));
  for (const [business, config] of Object.entries(source.commission.configuration)) {
    const row = document.split('\n').find((line) => line.startsWith(`| ${business} |`));
    assert.ok(row, business);
    const cells = row.split('|').map((cell) => cell.trim());
    assert.equal(cells[2], `${config.rateBasisPoints / 100}%`);
    if (config.cap.kind === 'none') {
      assert.equal(cells[3], '不封顶');
    } else {
      const unit = config.cap.unit === 'entire-service' ? '同次服务' : '每笔交易';
      assert.equal(cells[3], `${unit}${config.cap.amountCents / 100}元`);
    }
  }
});

test('review reproduces all nine ad prices and production deliverables', () => {
  const source = JSON.parse(read('docs/banner-standard-service-confirmed-20261026.json'));
  for (const [days, prices] of Object.entries(source.pricesCents)) {
    const expected = `| ${days}天 | ${prices.map((price) => `${price / 100}元`).join(' | ')} |`;
    assert.ok(document.includes(expected), expected);
  }
  assert.ok(document.includes(`| 可选标准制作 | ${source.customFeeCents / 100}元／笔 |`));
  assert.ok(document.includes(`${source.candidateCount}个候选方案，选定后${source.includedRevisionRounds}轮集中内容微调`));
});

test('review preserves free launch scope and marks unresolved trial and pricing proposals', () => {
  assert.ok(document.includes('试用期限、起算点及结束后的内容处理尚待决定'));
  assert.ok(document.includes('此前提出的建议为每家30天'));
  assert.ok(document.includes('该建议及具体结束处理尚未确认'));
  assert.ok(document.includes('以下为尚未实施的展示建议'));
  assert.ok(document.includes('首批暂缓收费，先免费基础展示'));
  assert.ok(document.includes('500元是预算上限，实际支出需核算'));
  assert.ok(document.includes('以上均为未扣成本的收入示例'));
  assert.ok(document.includes('准确数量、经营类型、资质、接单时段和具体收费接受程度尚未逐项记录'));
  for (const match of document.matchAll(/\]\(([^)]+)\)/g)) {
    if (!match[1].startsWith('https://')) {
      assert.ok(fs.existsSync(path.join(root, 'docs', match[1])), match[1]);
    }
  }
});
