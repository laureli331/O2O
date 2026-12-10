const cloud = require('wx-server-sdk');
const { createHandler } = require('./handler');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = createHandler({
  getContext: () => cloud.getWXContext(),
  getAllowedFingerprint: () => process.env.E02_PHONE_TEST_ACCOUNT_SHA256,
  exchangeCode: (code) => cloud.openapi.phonenumber.getPhoneNumber({ code }),
});
