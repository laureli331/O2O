const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const sharedRoot = path.resolve(__dirname, '../packages/shared/src');
function loadShared(file, cache = new Map()) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const source = fs.readFileSync(file, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'require', 'module', compiled)(module.exports, (specifier) => {
    assert.ok(specifier.startsWith('.'));
    return loadShared(path.resolve(path.dirname(file), `${specifier}.ts`), cache);
  }, module);
  return module.exports;
}

const { createRepairPublicationClient, parseRepairPublicationCatalog, reviewRepairPublicationDraft } =
  loadShared(path.join(sharedRoot, 'application/repair-publication-client.ts'));
const catalog = {
  communities: [{ id: 'community-2', label: '演示社区二' }, { id: 'community-1', label: '演示社区一' }],
  categories: [{ id: 'category-1', label: '演示水电维修' }],
};
const draft = {
  title: ' 修水龙头 ', description: ' 龙头漏水 ', landmark: ' ',
  communityId: 'community-1', categoryId: 'category-1',
  startDate: '2030-12-01', startTime: '09:00', endDate: '2030-12-01', endTime: '10:00',
};
const form = reviewRepairPublicationDraft(draft, catalog).value.form;
const receipt = {
  demandId: 'synthetic-demand', version: 1, revisionId: 'synthetic-revision',
  roundId: 'synthetic-round', roundVersion: 1, state: 'open',
};

function fixture({ publish, getResult, initial = null, failSave = false } = {}) {
  let pending = initial;
  let sequence = 0;
  const calls = [];
  const ports = {
    createRequestId: () => `synthetic-${++sequence}`,
    storage: {
      read: () => pending,
      save(request) {
        if (failSave) throw Error('storage unavailable');
        calls.push(['save', request]);
        pending = request;
      },
      clear() {
        calls.push(['clear']);
        pending = null;
      },
    },
    transport: {
      async publish(request) {
        calls.push(['publish', request]);
        return publish?.(request);
      },
      async getResult(request) {
        calls.push(['query', request]);
        return getResult?.(request);
      },
    },
  };
  return { ports, calls, read: () => pending, client: createRepairPublicationClient(ports) };
}

test('catalog and review retain stable IDs and enforce shared text and time rules', () => {
  assert.deepEqual(parseRepairPublicationCatalog(catalog), catalog);
  assert.deepEqual(parseRepairPublicationCatalog({ ...catalog, communities: [
    ...catalog.communities, { id: 'community-1', label: '重复记录' },
  ] }), { communities: [], categories: [] });
  for (const value of [JSON.stringify(catalog), null, { ...catalog, categories: [{ id: ' ', label: '无效' }] }]) {
    assert.deepEqual(parseRepairPublicationCatalog(value), { communities: [], categories: [] });
  }
  const reordered = { ...catalog, communities: [...catalog.communities].reverse() };
  assert.deepEqual(reviewRepairPublicationDraft(draft, reordered).value, {
    form: {
      kind: '维修', title: '修水龙头', description: '龙头漏水', communityId: 'community-1', categoryId: 'category-1',
      imageIds: [], time: { startDateTime: '2030-12-01T09:00', endDateTime: '2030-12-01T10:00' },
    },
    communityLabel: '演示社区一', categoryLabel: '演示水电维修',
  });
  for (const [change, reason] of [
    [{ communityId: 'stale' }, 'invalid-community'], [{ categoryId: 'stale' }, 'invalid-category'],
    [{ title: '😀'.repeat(31) }, 'invalid-title'], [{ description: ' ' }, 'invalid-description'],
    [{ landmark: '地'.repeat(51) }, 'invalid-landmark'], [{ endTime: '09:00' }, 'invalid-time'],
  ]) assert.deepEqual(reviewRepairPublicationDraft({ ...draft, ...change }, catalog), { ok: false, reasons: [reason] });
  assert.deepEqual(reviewRepairPublicationDraft({
    ...draft, title: '', categoryId: '', communityId: '', description: '', startDate: '', endDate: '',
  }, catalog), { ok: false, reasons: ['invalid-title', 'invalid-category', 'invalid-community', 'invalid-description', 'invalid-time'] });
});

test('submit saves the exact original payload before calling the gateway and blocks overlapping sends', async () => {
  let confirm;
  const f = fixture({ publish: () => new Promise(resolve => { confirm = resolve; }) });
  const submitting = f.client.submit(form);
  assert.deepEqual(await f.client.submit(form), { status: 'busy' });
  assert.deepEqual(await f.client.getResult(), { status: 'busy' });
  const command = {
    protocolVersion: 1, requestId: 'synthetic-1', objectId: 'me', operation: 'publish',
    operationKey: 'synthetic-1', payload: { form },
  };
  assert.deepEqual(f.calls, [['save', command], ['publish', command]]);
  confirm({ status: 'succeeded', requestId: command.requestId, value: receipt });
  assert.deepEqual(await submitting, { status: 'succeeded', requestId: command.requestId, value: receipt });
  assert.equal(f.read(), null);
  assert.deepEqual(f.calls.map(([mode]) => mode), ['save', 'publish', 'clear']);
});

test('a lost reply stays pending across client instances and only the original read resolves it', async () => {
  let lookup = 0;
  const f = fixture({
    publish() { throw Error('simulated lost response'); },
    getResult(query) {
      lookup += 1;
      return {
        status: 'succeeded', requestId: query.requestId,
        value: { original: { status: 'succeeded', requestId: lookup === 1 ? 'unrelated' : 'synthetic-1', value: receipt } },
      };
    },
  });
  const unknown = { status: 'unknown', requestId: 'synthetic-1' };
  assert.deepEqual(await f.client.submit(form), unknown);
  assert.deepEqual(f.calls.map(([mode]) => mode), ['save', 'publish']);
  const reopened = createRepairPublicationClient(f.ports);
  assert.equal(reopened.readPending().status, 'pending');
  assert.deepEqual(await reopened.submit({ ...form, title: '不同内容' }), unknown);
  assert.deepEqual(await reopened.getResult(), unknown);
  assert.equal(reopened.readPending().status, 'pending');
  assert.deepEqual(await reopened.getResult(), { status: 'succeeded', requestId: 'synthetic-1', value: receipt });
  assert.deepEqual(f.calls.slice(2), [
    ...['synthetic-2', 'synthetic-3'].map(requestId => ['query', {
      protocolVersion: 1, requestId, objectId: 'me', operation: 'getResult',
      payload: { module: 'demand', originalOperation: 'publish', originalOperationKey: 'synthetic-1' },
    }]),
    ['clear'],
  ]);
});

test('processing, invalid replies and query rejections retain the pending evidence', async () => {
  for (const [makeReply, expectedStatus] of [
    [request => ({ status: 'processing', requestId: request.requestId }), 'processing'],
    [request => ({ status: 'succeeded', requestId: request.requestId, value: { demandId: 'incomplete' } }), 'unknown'],
  ]) {
    const f = fixture({
      publish: makeReply,
      getResult: request => ({
        status: 'rejected', requestId: request.requestId,
        error: { code: 'ACCESS_DENIED', category: 'forbidden', requestId: request.requestId },
      }),
    });
    assert.deepEqual(await f.client.submit(form), { status: expectedStatus, requestId: 'synthetic-1' });
    const pending = f.read();
    assert.deepEqual(await f.client.getResult(), { status: 'unknown', requestId: 'synthetic-1' });
    assert.equal(f.read(), pending);
    assert.deepEqual(f.calls.map(([mode]) => mode), ['save', 'publish', 'query']);
  }
});

test('malformed stored evidence and failed persistence block writes without overwriting evidence', async () => {
  const malformed = { operationKey: 'retained-but-malformed' };
  const f = fixture({ initial: malformed });
  assert.deepEqual(f.client.readPending(), { status: 'storage-unavailable' });
  assert.deepEqual(await f.client.submit(form), { status: 'storage-unavailable' });
  assert.deepEqual(await f.client.getResult(), { status: 'storage-unavailable' });
  assert.equal(f.read(), malformed);
  assert.deepEqual(f.calls, []);
  const unavailable = fixture({ failSave: true });
  assert.deepEqual(await unavailable.client.submit(form), { status: 'storage-unavailable' });
  assert.deepEqual(unavailable.calls, []);
  assert.deepEqual(await unavailable.client.submit({ ...form, time: { ...form.time, endDateTime: 'invalid' } }), { status: 'invalid-form' });
  assert.deepEqual(await unavailable.client.getResult(), { status: 'no-pending' });
});

test('a silent storage failure cannot send a command without a durable original', async () => {
  const f = fixture();
  const client = createRepairPublicationClient({ ...f.ports, storage: { ...f.ports.storage, save() {} } });
  assert.equal((await client.submit(form)).status, 'storage-unavailable');
  assert.deepEqual(f.calls, []);
});

test('shared storage guards concurrent client instances and retains newer evidence after a delayed read', async () => {
  let firstRead;
  let count = 0;
  const f = fixture({
    getResult(query) {
      const reply = {
        status: 'succeeded', requestId: query.requestId,
        value: { original: { status: 'succeeded', requestId: 'synthetic-1', value: receipt } },
      };
      if (++count === 1) return new Promise(resolve => { firstRead = () => resolve(reply); });
      return reply;
    },
  });
  const secondary = createRepairPublicationClient(f.ports);
  await Promise.all([f.client.submit(form), secondary.submit(form)]);
  assert.deepEqual(f.calls.map(([mode]) => mode), ['save', 'publish']);
  const delayed = f.client.getResult();
  assert.equal((await secondary.getResult()).status, 'succeeded');
  assert.equal((await secondary.submit({ ...form, title: '新提交' })).status, 'unknown');
  const newer = f.read();
  firstRead();
  assert.equal((await delayed).status, 'succeeded');
  assert.equal(f.read(), newer);
  assert.equal(newer.payload.form.title, '新提交');
});
