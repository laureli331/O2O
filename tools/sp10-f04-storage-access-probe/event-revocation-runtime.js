'use strict';

const { Readable } = require('node:stream');
const { fileID } = require('./miniprogram/probe.js');

const env = 'cloud1-d2gjahlq39bf141c7';
const collection = 'sp10_f04_revocation_probe';

function createStorage(cloudbase, fetchFile = fetch) {
  const app = cloudbase.init({ env });
  return {
    async readPhase() {
      const result = await app.database().collection(collection).doc('phase').get();
      if (!Array.isArray(result?.data) || result.data.length !== 1 || result.data[0]?._id !== 'phase') return null;
      return result.data[0].phase;
    },
    async openFixedFile() {
      const result = await app.getTempFileURL({ fileList: [{ fileID, maxAge: 60 }] });
      const files = result?.fileList;
      if (!Array.isArray(files) || files.length !== 1) return null;
      const url = files[0]?.tempFileURL;
      if (typeof url !== 'string' || new URL(url).protocol !== 'https:') return null;
      const response = await fetchFile(url, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return null;
      }
      return Readable.fromWeb(response.body);
    },
  };
}

module.exports = { createStorage };
