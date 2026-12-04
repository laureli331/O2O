'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:http');
const test = require('node:test');
const { handleIdentityProbe } = require('../tools/sp10-f04-http-identity-probe');
const { appid } = require('../tools/sp01-device-probe/project.config.json');

const firstNonce = '0123456789abcdef0123456789abcdef';
const secondNonce = 'abcdef0123456789abcdef0123456789';
const fixtureBytes = Buffer.from([0, 1, 127, 128, 254, 255]);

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

test('binary probe returns exact synthetic bytes and refuses requests missing identity fields', async (t) => {
  const server = createServer(handleIdentityProbe);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/binary?nonce=' + firstNonce;
  const identityHeaders = { 'x-wx-openid': 'fixtureA', 'x-wx-appid': appid };
  const accepted = await fetch(url, { headers: identityHeaders });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('content-type'), 'application/octet-stream');
  assert.equal(accepted.headers.get('cache-control'), 'no-store, private');
  assert.equal(accepted.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(accepted.headers.get('location'), null);
  assert.deepEqual(Buffer.from(await accepted.arrayBuffer()), fixtureBytes);

  for (const response of [
    await fetch(url),
    await fetch(url, { headers: { 'x-wx-appid': appid } }),
    await fetch(url, { headers: { ...identityHeaders, 'x-wx-appid': 'different-app' } }),
    await fetch(url, { method: 'POST', headers: identityHeaders }),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store, private');
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  }
});

test('loopback SSE client receives the first frame before releasing the second', async (t) => {
  const firstFrame = 'data: ' + fixtureBytes.subarray(0, 3).toString('base64');
  const secondFrame = 'data: ' + fixtureBytes.subarray(3).toString('base64');
  const order = [];
  const client = new EventEmitter();
  const firstFrameReceived = once(client, 'first-frame');
  const server = createServer(async (_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, private',
    });
    order.push('first-write');
    response.write(firstFrame + '\n\n');
    await firstFrameReceived;
    if (response.destroyed) return;
    order.push('second-write');
    response.end(secondFrame + '\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    client.emit('first-frame');
    return new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  });

  const response = await fetch('http://127.0.0.1:' + server.address().port, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(response.headers.get('cache-control'), 'no-store, private');

  let body = '';
  let released = false;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    body += chunk;
    // HTTP read chunks need not align with SSE frame boundaries.
    if (!released && body.includes('\n\n')) {
      assert.equal(body, firstFrame + '\n\n');
      assert.deepEqual(order, ['first-write']);
      order.push('client-received-first');
      released = true;
      client.emit('first-frame');
    }
  }
  assert.deepEqual(order, ['first-write', 'client-received-first', 'second-write']);
  assert.equal(body, firstFrame + '\n\n' + secondFrame + '\n\n');
});
