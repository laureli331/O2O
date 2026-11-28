'use strict';

const { createHash } = require('node:crypto');
const { createServer } = require('node:http');

const expectedAppId = 'wx2414399d423dfb65';
const cacheHeaders = { 'Cache-Control': 'no-store, private' };
const fixtureBytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);

function handleIdentityProbe(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const nonces = url.searchParams.getAll('nonce');
  const openId = request.headers['x-wx-openid'];
  const appId = request.headers['x-wx-appid'];
  // This probe only observes the supplied identity fields and serves synthetic bytes.
  const hasExpectedIdentityFields = appId === expectedAppId
    && typeof openId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(openId);
  const isProbeRead = request.method === 'GET'
    && nonces.length === 1 && /^[a-f0-9]{32}$/.test(nonces[0])
    && hasExpectedIdentityFields;

  if (url.pathname === '/binary') {
    if (!isProbeRead) {
      response.writeHead(404, cacheHeaders).end();
      return;
    }
    response.writeHead(200, {
      ...cacheHeaders,
      'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    }).end(fixtureBytes);
    return;
  }

  let statusCode = 404;
  let result = { observed: false };

  if (url.pathname === '/identity' && isProbeRead) {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([nonces[0], appId, openId]))
      .digest('hex').slice(0, 24);
    statusCode = 200;
    result = { observed: true, fingerprint };
  }

  response.writeHead(statusCode, {
    ...cacheHeaders,
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(result));
}

if (require.main === module) {
  createServer(handleIdentityProbe).listen(9000, '0.0.0.0');
}

module.exports = { handleIdentityProbe };
