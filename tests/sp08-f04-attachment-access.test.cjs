'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const filePath = path.join(root, relativePath);
  if (cache.has(filePath)) return cache.get(filePath).exports;
  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filePath,
  }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module);
  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

const base = {
  actorRole: 'publisher',
  isPublished: false,
  isTaskEnded: false,
  hasUnresolvedDispute: false,
  attachmentId: 'att-1',
  disputeAttachmentIds: [],
};

test('F04 attachment access follows the confirmed participant and lifecycle rules', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );

  assert.deepEqual(evaluateErrandAttachmentAccess(base), { allowed: true, scope: 'publisher-management' });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'other' }), {
    allowed: false,
    reason: 'not-participant',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'selected-provider' }), {
    allowed: false,
    reason: 'not-selected-provider',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, isPublished: true }), {
    allowed: true,
    scope: 'publisher-management',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'selected-provider', isPublished: true }), {
    allowed: true,
    scope: 'task-fulfillment',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    actorRole: 'selected-provider',
    isPublished: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-2'],
  }), { allowed: false, reason: 'attachment-not-linked-to-dispute' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
  }), { allowed: false, reason: 'task-ended' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    actorRole: 'selected-provider',
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: [],
  }), { allowed: false, reason: 'attachment-not-linked-to-dispute' });
});

test('F04 former and unknown participants cannot read attachments in a new round', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );
  const selected = { ...base, actorRole: 'selected-provider', isPublished: true };
  assert.deepEqual(evaluateErrandAttachmentAccess(selected), { allowed: true, scope: 'task-fulfillment' });

  const ended = { ...selected, isTaskEnded: true };
  assert.deepEqual(evaluateErrandAttachmentAccess(ended), { allowed: false, reason: 'task-ended' });
  const disputed = { ...ended, hasUnresolvedDispute: true, disputeAttachmentIds: ['att-1'] };
  assert.deepEqual(evaluateErrandAttachmentAccess(disputed), { allowed: true, scope: 'dispute-handling' });

  // The server resolves the former provider as a non-participant for the reopened round.
  const reopened = { ...disputed, isTaskEnded: false };
  for (const actorRole of ['other', 'former-provider', undefined]) {
    assert.deepEqual(evaluateErrandAttachmentAccess({ ...reopened, actorRole }), {
      allowed: false, reason: 'not-participant',
    });
  }
});

test('F04 attachment reads reject incomplete lifecycle and dispute facts', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );
  const valid = {
    ...base, actorRole: 'selected-provider', isPublished: true,
    hasUnresolvedDispute: true, disputeAttachmentIds: ['att-1'],
  };
  assert.deepEqual(evaluateErrandAttachmentAccess(valid), { allowed: true, scope: 'dispute-handling' });

  for (const invalid of [
    { isPublished: 'true' },
    { isTaskEnded: undefined },
    { hasUnresolvedDispute: 'false' },
    { attachmentId: '' },
    { disputeAttachmentIds: 'att-1' },
    { disputeAttachmentIds: undefined },
    { disputeAttachmentIds: [42, 'att-1'] },
  ]) {
    assert.deepEqual(evaluateErrandAttachmentAccess({ ...valid, ...invalid }), {
      allowed: false, reason: 'invalid-facts',
    });
  }
});

test('F04 attachment access requires server-resolved roles and dispute links', () => {
  const source = fs.readFileSync(
    path.join(root, 'packages', 'shared', 'src', 'contracts', 'errand-attachment-access.ts'),
    'utf8',
  );
  assert.match(source, /server-resolved/i);
  assert.match(source, /client-supplied.*must not be used/i);
});
