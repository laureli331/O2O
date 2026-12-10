const { createHash } = require('node:crypto');

const targetAppId = 'wx2414399d423dfb65';

function createHandler({ getContext, getAllowedFingerprint, exchangeCode }) {
  return async (event) => {
    try {
      const { APPID, OPENID } = getContext();
      if (APPID !== targetAppId || typeof OPENID !== 'string' || !OPENID) return { verified: false };

      const fingerprint = createHash('sha256').update(`e02-phone-probe\0${APPID}\0${OPENID}`).digest('hex');
      const allowed = fingerprint === getAllowedFingerprint();
      if (event?.mode === 'inspect') return allowed ? { allowed } : { allowed, fingerprint };
      if (!allowed || event?.mode !== 'verify' || typeof event.code !== 'string'
        || !event.code.trim() || event.code.length > 512) return { verified: false };

      const phone = (await exchangeCode(event.code))?.phoneInfo?.purePhoneNumber;
      return { verified: typeof phone === 'string' && /^\d{4,15}$/.test(phone) };
    } catch {
      return { verified: false };
    }
  };
}

module.exports = { createHandler };
