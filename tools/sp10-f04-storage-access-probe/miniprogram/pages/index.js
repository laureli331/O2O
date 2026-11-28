'use strict';

const { runStorageAccessProbe } = require('../probe');

Page({
  data: { running: false, report: '' },

  async runCheck() {
    if (this.data.running) return;
    this.setData({ running: true, report: '' });
    const result = await runStorageAccessProbe(wx.cloud);
    this.setData({ running: false, report: JSON.stringify(result, null, 2) });
  },

  copyResult() {
    if (this.data.report) wx.setClipboardData({ data: this.data.report });
  },
});
