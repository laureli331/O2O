const env = 'cloud1-d2gjahlq39bf141c7';

async function callProbe(data) {
  const { result } = await wx.cloud.callFunction({ name: 'e02PhoneProbe', config: { env }, data });
  return result;
}

Page({
  data: { busy: false, ready: false, finished: false, message: '' },

  async checkAccount() {
    if (this.data.busy) return;
    this.setData({ busy: true, ready: false });
    try {
      await wx.cloud.init({ env });
      const result = await callProbe({ mode: 'inspect' });
      if (result?.allowed === true) {
        this.setData({ ready: true, message: '测试账号已就绪' });
      } else if (typeof result?.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(result.fingerprint)) {
        this.setData({ message: `测试账号指纹 ${result.fingerprint}` });
      } else {
        this.setData({ message: '当前微信账号无法完成检查' });
      }
    } catch {
      this.setData({ message: '检查测试账号失败' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async verifyPhone(event) {
    if (!this.data.ready || this.data.busy || this.data.finished) return;
    const code = event?.detail?.code;
    if (event?.detail?.errMsg !== 'getPhoneNumber:ok' || typeof code !== 'string' || !code) {
      this.setData({ message: '未取得手机号授权，未请求服务端' });
      return;
    }

    this.setData({ busy: true, finished: true });
    try {
      const result = await callProbe({ mode: 'verify', code });
      this.setData({ message: result?.verified === true ? '服务端核验成功' : '服务端核验失败' });
    } catch {
      this.setData({ message: '服务端调用失败' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
