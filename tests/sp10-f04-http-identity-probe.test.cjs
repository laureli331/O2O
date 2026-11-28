'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const test = require('node:test');
const { handleIdentityProbe } = require('../tools/sp10-f04-http-identity-probe');
const { appid } = require('../tools/sp01-device-probe/project.config.json');

const firstNonce = '0123456789abcdef0123456789abcdef';
const secondNonce = 'abcdef0123456789abcdef0123456789';

test('identity probe returns only a per-run fingerprint for a matching app and observed account', async (t) => {
  const server = createServer(handleIdentityProbe);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (account, nonce = firstNonce) => fetch(origin + '/identity?nonce=' + nonce, {
    headers: { 'x-wx-openid': account, 'x-wx-appid': appid },
  });
  const first = await request('fixtureA');
  const body = await first.json();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(Object.keys(body), ['observed', 'fingerprint']);
  assert.equal(body.observed, true);
  assert.match(body.fingerprint, /^[a-f0-9]{24}$/);
  assert.deepEqual(await (await request('fixtureA')).json(), body);
  assert.notEqual((await (await request('fixtureB')).json()).fingerprint, body.fingerprint);
  assert.notEqual((await (await request('fixtureA', secondNonce)).json()).fingerprint, body.fingerprint);

  for (const response of [
    await fetch(origin + '/identity?nonce=' + firstNonce + '&openid=fixtureA&appid=' + appid),
    await fetch(origin + '/identity?nonce=' + firstNonce, {
      headers: { 'x-wx-openid': 'fixtureA', 'x-wx-appid': 'different-app' },
    }),
    await request('fixtureA', 'invalid'),
    await request('fixtureA', firstNonce + '&nonce=' + secondNonce),
  ]) {
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { observed: false });
  }
});
