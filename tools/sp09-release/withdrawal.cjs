'use strict';

const { createSp09IdentityWithdrawalMain } = require('../../apps/cloud-functions/src/entrypoints/sp09-identity-withdrawal-main');
const cloudbase = require('@cloudbase/node-sdk');
const wx = require('wx-server-sdk');

let handler;

exports.main = async event => {
  try {
    if (!handler) {
      const env = process.env.SP09_ENV_ID;
      const expectedWechatAppId = process.env.SP09_WECHAT_APP_ID;
      const signingKey = process.env.SP09_WITHDRAWAL_SIGNING_KEY;
      const privateKey = process.env.SP09_ENVELOPE_PRIVATE_KEY_B64;
      const runtime = cloudbase.getCloudbaseContext();
      if (!env || !expectedWechatAppId || !signingKey || !privateKey
        || (runtime.TCB_ENV || runtime.SCF_NAMESPACE) !== env) return null;

      wx.init({ env: wx.DYNAMIC_CURRENT_ENV });
      handler = createSp09IdentityWithdrawalMain(cloudbase.init({ env }).database(), {
        expectedWechatAppId,
        signingKey,
        envelopePrivateKeyPem: Buffer.from(privateKey, 'base64').toString('utf8'),
        getWXContext: () => wx.getWXContext(),
        withdrawalsEnabled: () => (process.env.SP09_WITHDRAWAL_MODE ?? 'enabled') === 'enabled',
      });
    }
    return await handler(event);
  } catch {
    return null;
  }
};
