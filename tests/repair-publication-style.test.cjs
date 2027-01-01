'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const postcss = require('postcss');
const pxtransform = require('postcss-pxtransform');

test('repair publication fallback keeps WeChat capsule clearance in fixed pixels', async () => {
  const path = resolve(__dirname, '../apps/mini-program/src/pages/repair-publish/index.css');
  const result = await postcss([pxtransform({ platform: 'weapp', designWidth: 750 })])
    .process(readFileSync(path, 'utf8'), { from: path });
  const declarations = new Map();
  result.root.walkRules('.repair-header', rule => {
    rule.walkDecls(declaration => { declarations.set(declaration.prop, declaration.value); });
  });
  assert.match(declarations.get('min-height'), /^44px$/i);
  assert.match(declarations.get('padding'), /^env\(safe-area-inset-top\) 102px 0 20rpx$/i);
});
