'use strict';

const { createHash } = require('node:crypto');
const { createServer } = require('node:http');

const expectedAppId = 'wx2414399d423dfb65';

function handleIdentityProbe(request, response) {
  const url = new URL(request.url, 'http://localhost');
  const nonces = url.searchParams.getAll('nonce');
  const openId = request.headers['x-wx-openid'];
  const appId = request.headers['x-wx-appid'];
  let statusCode = 404;
  let result = { observed: false };

  if (
    request.method === 'GET' && url.pathname === '/identity'
    && nonces.length === 1 && /^[a-f0-9]{32}$/.test(nonces[0])
    && appId === expectedAppId
    && typeof openId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(openId)
  ) {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([nonces[0], appId, openId]))
      .digest('hex').slice(0, 24);
    statusCode = 200;
    result = { observed: true, fingerprint };
  }

  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, private',
  });
  response.end(JSON.stringify(result));
}

if (require.main === module) {
  createServer(handleIdentityProbe).listen(9000, '0.0.0.0');
}

module.exports = { handleIdentityProbe };
