const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sharedRoot = path.join(root, 'packages', 'shared', 'src');
function load(relativePath, cache = new Map()) {
  const filePath = path.resolve(sharedRoot, relativePath.endsWith('.ts') ? relativePath : `${relativePath}.ts`);
  if (cache.has(filePath)) return cache.get(filePath);
  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module.exports);
  new Function('exports', 'require', 'module', javascript)(module.exports, (specifier) => {
    assert.ok(specifier.startsWith('.'));
    const resolved = path.resolve(path.dirname(filePath), specifier);
    return load(path.relative(sharedRoot, fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts')), cache);
  }, module);
  cache.set(filePath, module.exports);
  return module.exports;
}
const { parseErrandRequestPublicationCommand, ERRAND_TASK_TYPES } = load('contracts/errand-request-publication.ts');

function command(payload, operation = 'errand.publish') {
  const requestPayload = { title: '代取包裹', description: '今天帮忙取送一个包裹',
    taskType: ERRAND_TASK_TYPES[0], community: '幸福社区', serviceFeeYuan: '12.30',
    startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00',
    attachmentAssetIds: [], pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', ...payload };
  for (const [field, value] of Object.entries(requestPayload)) if (value === undefined) delete requestPayload[field];
  return {
    protocolVersion: 1, requestId: 'req-1', objectId: 'new-errand-request', operation,
    operationKey: 'publish-1', payload: requestPayload,
  };
}

test('projects a valid errand request into public and private views with initial lifecycle facts', () => {
  const result = parseErrandRequestPublicationCommand(command({ landmark: ' 南门 ' }));
  assert.equal(result.ok, true);
  assert.equal(result.value.publicProjection.serviceFeeFen, 1230);
  assert.equal(result.value.publicProjection.landmark, '南门');
  assert.equal(result.value.privateProjection.pickupAddress, '小区驿站');
  assert.equal(result.value.privateProjection.deliveryAddress, '幸福社区东门');
  assert.deepEqual(result.value.privateProjection.attachmentAssetIds, []);
  assert.equal('attachmentAssetIds' in result.value.publicProjection, false);
  assert.equal('pickupAddress' in result.value.publicProjection, false);
  assert.equal(result.value.initialStatus, 'open');
  assert.equal(result.value.initialVersion, 1);
});

test('errand public projection excludes inherited landmark and submitted private contact fields', () => {
  const input = command({ contactName: '测试联系人', recipientPhone: '13800138000', pickupCode: 'TEST-CODE' });
  const payload = Object.assign(Object.create({ landmark: '未提交的地标' }), input.payload);
  const result = parseErrandRequestPublicationCommand({ ...input, payload });
  assert.equal(result.ok, true);
  for (const field of ['landmark', 'pickupAddress', 'deliveryAddress', 'contactName', 'recipientPhone', 'pickupCode']) {
    assert.equal(Object.hasOwn(result.value.publicProjection, field), false, field);
  }
  assert.equal(result.value.privateProjection.recipientPhone, '13800138000');
  assert.equal(result.value.privateProjection.pickupCode, 'TEST-CODE');
});

test('accepts only the confirmed task type set and requires type-specific fields', () => {
  for (const taskType of ERRAND_TASK_TYPES) {
    const payload = taskType === '代买日用品/菜/饭'
      ? { taskType, pickupAddress: undefined, deliveryAddress: '小区东门', purchaseDescription: '青菜两斤', goodsEstimateYuan: '25.50' }
      : { taskType, pickupAddress: '取件点', deliveryAddress: '送达点' };
    const parsed = parseErrandRequestPublicationCommand(command(payload));
    assert.equal(parsed.ok, true, `${taskType}: ${parsed.ok ? 'ok' : parsed.reason}`);
  }
  assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '普通代排队/取号' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代买日用品/菜/饭', pickupAddress: undefined, purchaseDescription: '苹果', goodsEstimateYuan: '10' })).ok, true);
  assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代买日用品/菜/饭', pickupAddress: undefined, purchaseDescription: '苹果', goodsEstimateYuan: undefined })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代打印送达', pickupAddress: undefined })).ok, false);
});

test('validates service fee, estimated goods amount, time range and attachment boundaries', () => {
  assert.equal(parseErrandRequestPublicationCommand(command({ serviceFeeYuan: '0' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ serviceFeeYuan: '99999.99' })).ok, true);
  assert.equal(parseErrandRequestPublicationCommand(command({ serviceFeeYuan: '100000' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ serviceFeeYuan: '1.001' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ startDateTime: '2026-12-03T18:00', endDateTime: '2026-12-03T18:00' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ attachmentAssetIds: Array.from({ length: 9 }, (_, index) => `asset-${index}`) })).ok, true);
  assert.equal(parseErrandRequestPublicationCommand(command({ attachmentAssetIds: Array.from({ length: 10 }, (_, index) => `asset-${index}`) })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代买日用品/菜/饭', pickupAddress: undefined, purchaseDescription: '苹果', goodsEstimateYuan: '0' })).ok, false);
});

test('validates optional phone and rejects malformed present conditional fields', () => {
  assert.equal(parseErrandRequestPublicationCommand(command({ recipientPhone: '13800138000' })).ok, true);
  for (const recipientPhone of ['', '1380013800', '1380013800a', 13800138000, null]) {
    assert.equal(parseErrandRequestPublicationCommand(command({ recipientPhone })).ok, false);
  }
  for (const pickupAddress of ['', null, 1]) {
    assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代买日用品/菜/饭', pickupAddress, purchaseDescription: '苹果', goodsEstimateYuan: '10' })).ok, false);
  }
  for (const purchaseDescription of ['', null, 1]) {
    assert.equal(parseErrandRequestPublicationCommand(command({ purchaseDescription })).ok, false);
  }
  for (const goodsEstimateYuan of ['', null, 0, '0', '1.001']) {
    assert.equal(parseErrandRequestPublicationCommand(command({ taskType: '代买日用品/菜/饭', pickupAddress: undefined, purchaseDescription: '苹果', goodsEstimateYuan })).ok, false);
  }
  for (const contactName of ['', null, 1]) assert.equal(parseErrandRequestPublicationCommand(command({ contactName })).ok, false);
  for (const pickupCode of ['', null, 1]) assert.equal(parseErrandRequestPublicationCommand(command({ pickupCode })).ok, false);
});

test('rejects unexpected command or payload fields and does not trust client identity/time fields', () => {
  assert.equal(parseErrandRequestPublicationCommand(command({}, 'repair.publish')).ok, false);
  assert.equal(parseErrandRequestPublicationCommand({ ...command({}), actorId: 'client-actor' }).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ ownerId: 'client-owner' })).ok, false);
  assert.equal(parseErrandRequestPublicationCommand(command({ receivedAtEpochMs: 1 })).ok, false);
});

test('publication contract source is linked to approved task types and does not implement cloud persistence', () => {
  const preview = fs.readFileSync(path.join(root, 'previews', 'v04.html'), 'utf8');
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'errand-request-publication.ts'), 'utf8');
  for (const taskType of ERRAND_TASK_TYPES) assert.ok(preview.includes(taskType));
  assert.match(source, /atomic persistence remain server duties/);
  assert.doesNotMatch(source, /from ['"](?:wx|cloudbase|@cloudbase)\b/);
});
