'use strict';

const { fileID } = require('./miniprogram/probe.js');
const { readIdentity, main: checkIdentity } = require('./event-identity-check.js');
const { TARGET_APP_ID } = require('../sp01-storage-probe/cloudfunctions/sp01IdentityProbe/identity-contract.js');

const nonce = 'be89fa3e41d0479cbf13707580db4be4';
const taskId = 'f04-probe-task';
const attachmentId = 'f04-probe-file';
const roundId = 'f04-probe-round';
const accountId = 'f04-probe-reader';
const expectedBytes = Buffer.from([0, 1, 127, 128, 254, 255]);

function createProbe(createEventHandler, loadStorage, expectedFingerprint = 'f6ce59523e355c43de1b11e5') {
  return async (event, context) => {
    const check = await checkIdentity({ nonce }, context);
    if (!check.ok || check.fingerprint !== expectedFingerprint) return { status: 404, storageReads: 0 };
    if (event?.taskId !== taskId || event?.attachmentId !== attachmentId || Object.keys(event).length !== 2) {
      return { status: 400, storageReads: 0 };
    }
    const { APPID: appId, OPENID: openId } = readIdentity(context);
    const binding = { appId, openId, accountId };

    let storageReads = 0;
    try {
      const storage = loadStorage();
      const read = createEventHandler(async (reference) => {
        if (reference !== fileID) return null;
        storageReads += 1;
        return storage.openFixedFile();
      });
      const result = await read(event, {
        expectedWechatAppId: TARGET_APP_ID,
        maxFileBytes: expectedBytes.length,
        readVerifiedWechatIdentity: async () => ({ appId, openId }),
        findWechatAccountBindings: async () => [binding],
        readCurrentGrant: async () => {
          const phase = await storage.readPhase();
          if (phase === 'ungranted') return null;
          if (phase !== 'granted' && phase !== 'revoked') throw new Error('UNKNOWN_TEST_PHASE');
          return {
            taskId, attachmentId, accountId, currentRoundId: roundId, authorizedRoundId: roundId,
            storageReference: fileID, actorRole: 'selected-provider', isPublished: true,
            isTaskEnded: phase === 'revoked', hasUnresolvedDispute: false, disputeAttachmentIds: [],
          };
        },
      });
      if (result.status !== 200) return { status: result.status, storageReads };
      if (!Buffer.from(result.dataBase64, 'base64').equals(expectedBytes)) return { status: 503, storageReads };
      return { ...result, storageReads };
    } catch {
      return { status: 503, storageReads };
    }
  };
}

module.exports = { createProbe };
