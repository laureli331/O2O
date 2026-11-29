'use strict';

const { fileID } = require('./miniprogram/probe.js');
const expected = Buffer.from([0, 1, 127, 128, 254, 255]);

function createHandler(loadStorage) {
  return async (event) => {
    if (event?.action === 'inspect') {
      return { ok: true, probe: 'sp10-f04-storage-server', nodeVersion: process.version };
    }
    if (event?.action !== 'read') return { ok: false, code: 'INVALID_ACTION' };

    let storage;
    try {
      storage = loadStorage();
    } catch {
      return { ok: false, code: 'STORAGE_INIT_FAILED' };
    }
    try {
      const { fileContent } = await storage.downloadFile({ fileID });
      if (!Buffer.isBuffer(fileContent)) return { ok: false, code: 'EXPECTED_BYTES' };
      const matches = fileContent.equals(expected);
      return { ok: matches, bytes: fileContent.length, matches };
    } catch {
      return { ok: false, code: 'STORAGE_READ_FAILED' };
    }
  };
}

exports.createHandler = createHandler;
exports.main = createHandler(() => {
  const cloudbase = require('@cloudbase/node-sdk');
  return cloudbase.init({ env: 'cloud1-d2gjahlq39bf141c7' });
});
