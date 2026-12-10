const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const probe = join(__dirname, '../tools/e02-phone-probe');
const { createHandler } = require(join(probe, 'cloudfunctions/e02PhoneProbe/handler'));

test('each mini program page includes its platform entry files', () => {
  const root = join(probe, 'miniprogram');
  const { pages } = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8'));
  assert.ok(pages.length > 0);
  for (const pagePath of pages) {
    assert.deepEqual(JSON.parse(readFileSync(join(root, `${pagePath}.json`), 'utf8')), {});
    for (const extension of ['js', 'wxml', 'wxss']) {
      assert.ok(readFileSync(join(root, `${pagePath}.${extension}`), 'utf8').trim());
    }
  }
});

test('phone exchange requires the test app and the selected account', async () => {
  let caller = { APPID: 'wx2414399d423dfb65', OPENID: 'test-account' };
  let allowed;
  const exchanges = [];
  const handle = createHandler({
    getContext: () => caller,
    getAllowedFingerprint: () => allowed,
    exchangeCode: async (code) => {
      exchanges.push(code);
      return { phoneInfo: { purePhoneNumber: '12345' } };
    },
  });
  const request = { mode: 'verify', code: 'synthetic-code' };
  assert.deepEqual(await handle(request), { verified: false });
  const enrollment = await handle({ mode: 'inspect' });
  assert.equal(enrollment.allowed, false);
  assert.match(enrollment.fingerprint, /^[a-f0-9]{64}$/);
  allowed = enrollment.fingerprint;
  assert.deepEqual(await handle({ mode: 'inspect' }), { allowed: true });
  assert.deepEqual(await handle({ ...request, code: ' ' }), { verified: false });
  caller = { ...caller, OPENID: 'other-account' };
  assert.deepEqual(await handle({ ...request, fingerprint: allowed }), { verified: false });
  caller = { APPID: 'other-app', OPENID: 'test-account' };
  assert.deepEqual(await handle(request), { verified: false });
  assert.deepEqual(exchanges, []);
  caller = { APPID: 'wx2414399d423dfb65', OPENID: 'test-account' };
  assert.deepEqual(await handle(request), { verified: true });
  assert.deepEqual(exchanges, ['synthetic-code']);
  allowed = 'disabled';
  assert.deepEqual(await handle(request), { verified: false });
  assert.deepEqual(exchanges, ['synthetic-code']);
});

test('SDK errors and incomplete replies produce only a false result', async () => {
  for (const exchangeCode of [async () => ({}), async () => { throw new Error('private detail'); }]) {
    let allowed;
    const handle = createHandler({
      getContext: () => ({ APPID: 'wx2414399d423dfb65', OPENID: 'test-account' }),
      getAllowedFingerprint: () => allowed,
      exchangeCode,
    });
    allowed = (await handle({ mode: 'inspect' })).fingerprint;
    assert.deepEqual(await handle({ mode: 'verify', code: 'synthetic-code' }), { verified: false });
  }
});

test('the phone button uses the combined authorization and calls only once from the page', async () => {
  const markup = readFileSync(join(probe, 'miniprogram/pages/index.wxml'), 'utf8');
  assert.match(markup, /open-type="getPhoneNumber\|agreePrivacyAuthorization" bindgetphonenumber="verifyPhone"/);
  let page;
  const requests = [];
  vm.runInNewContext(readFileSync(join(probe, 'miniprogram/pages/index.js'), 'utf8'), {
    Page: (definition) => { page = definition; },
    wx: { cloud: {
      init: async () => {},
      callFunction: async ({ data }) => {
        requests.push(data.mode);
        return { result: data.mode === 'inspect' ? { allowed: true } : { verified: true } };
      },
    } },
  });
  page.setData = (updates) => Object.assign(page.data, updates);
  const consent = { detail: { errMsg: 'getPhoneNumber:ok', code: 'synthetic-code' } };
  await page.verifyPhone(consent);
  await page.checkAccount();
  await page.verifyPhone({ detail: { errMsg: 'getPhoneNumber:fail user deny', code: 'ignored' } });
  assert.deepEqual(requests, ['inspect']);
  assert.match(page.data.message, /未请求服务端/);
  await Promise.all([page.verifyPhone(consent), page.verifyPhone(consent)]);
  await page.verifyPhone(consent);
  assert.deepEqual(requests, ['inspect', 'verify']);
  assert.equal(page.data.message, '服务端核验成功');
});
