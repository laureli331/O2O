'use strict';

const env = 'cloud1-d2gjahlq39bf141c7';
const fileID = 'cloud://' + env + '.636c-cloud1-d2gjahlq39bf141c7-1518394589'
  + '/sp10-f04-synthetic-3c590c740a5a4a24b13906aec67356f2.bin';

function summarizeCodes(value) {
  if (Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^(?:-?[0-9]{1,12}|[A-Z][A-Z0-9_]{0,47})$/.test(value)) {
    return value;
  }
  return null;
}

async function runStorageAccessProbe(cloud) {
  try {
    await cloud.init({ env, traceUser: false });
  } catch (error) {
    return { stage: 'init', code: summarizeCodes(error?.errCode ?? error?.code) };
  }

  const [download, link] = await Promise.allSettled([
    Promise.resolve().then(() => cloud.downloadFile({ fileID })),
    Promise.resolve().then(() => cloud.getTempFileURL({ fileList: [fileID] })),
  ]);
  const file = download.value;
  const items = link.value?.fileList;
  const [first] = Array.isArray(items) && items.length === 1 ? items : [];
  const item = first?.fileID === undefined || first.fileID === fileID ? first : undefined;
  return {
    downloaded: !!file?.tempFilePath && (file.statusCode === undefined || file.statusCode === 200),
    downloadCode: summarizeCodes(file?.statusCode ?? download.reason?.errCode ?? download.reason?.code),
    linkIssued: !!item?.tempFileURL,
    linkCode: summarizeCodes(item?.status ?? item?.code ?? link.reason?.errCode ?? link.reason?.code),
  };
}

module.exports = { fileID, runStorageAccessProbe };
