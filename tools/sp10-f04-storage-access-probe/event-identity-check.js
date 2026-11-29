'use strict';

const { createIdentityHandler } = require('../sp01-storage-probe/cloudfunctions/sp01IdentityProbe/handler.js');
const { validateNonce } = require('../sp01-storage-probe/cloudfunctions/sp01IdentityProbe/identity-contract.js');

function readIdentity(context) {
  if (!context || typeof context !== 'object') return null;
  if (typeof context.environment === 'string' && context.environment.length > 0) {
    try {
      const value = JSON.parse(context.environment);
      return { APPID: value?.WX_APPID, OPENID: value?.WX_OPENID };
    } catch {
      return null;
    }
  }
  if (typeof context.environ !== 'string') return null;
  const values = new Map();
  for (const item of context.environ.split(';')) {
    const separator = item.indexOf('=');
    const key = item.slice(0, separator);
    if (separator < 0 || (key !== 'WX_APPID' && key !== 'WX_OPENID')) continue;
    if (values.has(key)) return null;
    values.set(key, item.slice(separator + 1));
  }
  return { APPID: values.get('WX_APPID'), OPENID: values.get('WX_OPENID') };
}

exports.readIdentity = readIdentity;
exports.main = async (event, context) => {
  if (!validateNonce(event?.nonce)) return { ok: false, code: 'INVALID_NONCE' };
  const identity = readIdentity(context);
  const appId = identity?.APPID;
  const openId = identity?.OPENID;
  if (typeof appId !== 'string' || !appId || appId.trim() !== appId
    || typeof openId !== 'string' || !openId || openId.trim() !== openId) {
    return { ok: false, code: 'IDENTITY_CONTEXT_MISSING' };
  }
  const result = await createIdentityHandler({ getWXContext: () => identity })({ nonce: event.nonce });
  return result.success
    ? { ok: true, fingerprint: result.fingerprint }
    : { ok: false, code: result.errorCode };
};
