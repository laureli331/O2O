const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sharedRoot = path.join(root, 'packages', 'shared', 'src');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const filePath = path.resolve(sharedRoot, relativePath.endsWith('.ts') ? relativePath : `${relativePath}.ts`);
  if (cache.has(filePath)) return cache.get(filePath);
  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filePath,
  }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module.exports);
  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `shared contract loaded runtime dependency: ${specifier}`);
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const moduleFile = fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts');
    return loadTypeScriptModule(path.relative(sharedRoot, moduleFile), cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

const { parseRepairRequestPublicationCommand } = loadTypeScriptModule('contracts/repair-request-publication.ts');

function command(payload, extra = {}) {
  return {
    protocolVersion: 1,
    requestId: 'req-1',
    objectId: 'new-repair-request',
    operation: 'repair.publish',
    operationKey: 'publish-1',
    payload: {
      title: '修理水龙头',
      description: '厨房水龙头漏水',
      business: 'repair',
      repairCategory: '家电维修',
      community: '幸福社区',
      imageAssetIds: ['asset-1'],
      startDateTime: '2026-12-01T09:00',
      endDateTime: '2026-12-03T18:00',
      ...payload,
    },
    ...extra,
  };
}

test('publication parser projects an open version-one repair request and keeps private address separate', () => {
  const result = parseRepairRequestPublicationCommand(command({
    landmark: '  南门  ',
    privateDetailAddress: '  3栋101室  ',
  }));
  assert.equal(result.ok, true);
  assert.equal(result.value.initialStatus, 'open');
  assert.equal(result.value.initialVersion, 1);
  assert.deepEqual(result.value.publicText, {
    title: '修理水龙头',
    description: '厨房水龙头漏水',
    business: 'repair',
    community: '幸福社区',
    landmark: '南门',
  });
  assert.equal(result.value.privateDetailAddress, '3栋101室');
  assert.equal(Object.hasOwn(result.value.publicText, 'privateDetailAddress'), false);
});

test('repair publication does not carry forward an inherited private address', () => {
  const input = command({});
  const payload = Object.assign(Object.create({
    privateDetailAddress: '未提交的详细地址',
    landmark: 123,
  }), input.payload);
  const result = parseRepairRequestPublicationCommand({ ...input, payload });
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result.value, 'privateDetailAddress'), false);
  assert.equal(Object.hasOwn(result.value.command.payload, 'privateDetailAddress'), false);
  assert.equal(Object.hasOwn(result.value.publicText, 'landmark'), false);
  assert.equal(Object.hasOwn(result.value.publicText, 'privateDetailAddress'), false);
});

test('publication parser rejects wrong operation and unsupported client claims', () => {
  assert.equal(parseRepairRequestPublicationCommand(command({}, { operation: 'repair.close' })).ok, false);
  for (const forgedField of ['ownerId', 'actorId', 'receivedAtEpochMs', 'status', 'version']) {
    assert.equal(parseRepairRequestPublicationCommand(command({}, { [forgedField]: 'self-asserted' })).ok, false);
  }
  assert.equal(parseRepairRequestPublicationCommand(command({ ownerId: 'self-asserted' })).ok, false);
  assert.equal(parseRepairRequestPublicationCommand(command({}, { expectedVersion: 1 })).ok, false);
});

test('publication parser retains valid client data but rejects invalid business, images, time, and address', () => {
  const valid = parseRepairRequestPublicationCommand(command({ landmark: '', imageAssetIds: [] }));
  assert.equal(valid.ok, true);
  assert.equal(parseRepairRequestPublicationCommand(command({ business: 'errand' })).ok, false);
  assert.equal(parseRepairRequestPublicationCommand(command({ imageAssetIds: Array(10).fill('a') })).ok, false);
  assert.equal(parseRepairRequestPublicationCommand(command({ imageAssetIds: [''] })).ok, false);
  assert.equal(parseRepairRequestPublicationCommand(command({ endDateTime: '2026-12-01T08:00' })).ok, false);
  assert.equal(parseRepairRequestPublicationCommand(command({ privateDetailAddress: 'x'.repeat(201) })).ok, true);
  assert.equal(parseRepairRequestPublicationCommand(command({ privateDetailAddress: 12 })).ok, false);
});

test('repair publication requires an explicit category, asset list, and service times', () => {
  const input = command({ imageAssetIds: [] });
  assert.equal(parseRepairRequestPublicationCommand(input).ok, true);

  for (const [field, reason] of Object.entries({
    repairCategory: 'invalid-repair-category',
    imageAssetIds: 'invalid-image-assets',
    startDateTime: 'invalid-service-time-invalid-start-date-time',
    endDateTime: 'invalid-service-time-invalid-end-date-time',
  })) {
    const payload = { ...input.payload };
    delete payload[field];
    assert.deepEqual(parseRepairRequestPublicationCommand({ ...input, payload }), { ok: false, reason }, field);
    const inherited = Object.assign(Object.create({ [field]: input.payload[field] }), payload);
    assert.deepEqual(parseRepairRequestPublicationCommand({ ...input, payload: inherited }), { ok: false, reason }, field);
  }
});

test('published repair command contract keeps rules in shared and names the SP08 transaction mapping', () => {
  const sharedIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  assert.match(sharedIndex, /repair-request-publication/);
  const progress = fs.readFileSync(path.join(root, 'docs', 'first-release-plan-20261123.md'), 'utf8');
  assert.match(progress, /FR00-02.*维修需求发布/s);
});
