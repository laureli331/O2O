'use strict';

const wx = require('wx-server-sdk');
const cloudbase = require('@cloudbase/node-sdk');
const { createProtectedLiveIsolation } = require('./probe.cjs');
const environment = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
const { version } = require('@cloudbase/node-sdk/package.json');

wx.init({ env: wx.DYNAMIC_CURRENT_ENV });
exports.main = async (event) => {
  const runtime = TCB_ENV || SCF_NAMESPACE;
  if (runtime !== environment || version !== '4.2.1') return { status: 'unavailable' };
  const privateKey = process.env.SP09_ENVELOPE_PRIVATE_KEY_B64;
  if (!privateKey) return null;
  return createProtectedLiveIsolation(cloudbase.init({ env: environment, endPointMode: 'GATEWAY' }).database(), {
    environment: runtime, appId: 'wx2414399d423dfb65', getWechatContext: () => wx.getWXContext(),
  }, {
    run: process.env.SP09_LIVE_RUN || '', operatorDigest: process.env.SP09_LIVE_OPERATOR_DIGEST || '',
    signingKey: process.env.SP09_LIVE_SIGNING_KEY || '', expiresAt: Number(process.env.SP09_LIVE_EXPIRES_AT),
    releaseAt: Number(process.env.SP09_LIVE_RELEASE_AT),
    envelopePrivateKeyPem: Buffer.from(privateKey, 'base64').toString('utf8'),
  }, aggregate => console.warn(JSON.stringify(aggregate)))(event);
};
