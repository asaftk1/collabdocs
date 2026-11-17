// In-memory implementation of IdentityProvider (src/ports/identity.js), for unit tests only (P3-D4; never
// shipped). It understands the same one-time codes as the HTTP fake WorkOS (tests/helpers/fake-workos.js),
// so the shared contract (tests/contract/identity.contract.js) runs unchanged on both:
//   "user." + base64url(JSON { email, id? })  -> that user signs in (each code works once)
//   "fail." + <status>                         -> the provider answers that status
//   "slow." + <ms>                             -> past the 3 s timeout: the call does not complete
// By default it does not wait: durationMs is `waitMs` (default 7 ms), or the timeout for a slow code. With
// `realWaitMs` it really waits that long on a successful exchange and reports the measured time.
const crypto = require('node:crypto');

const timeoutMs = 3000;
const providers = { google: 'GoogleOAuth' };

function createMemoryIdentity({ waitMs = 7, realWaitMs = 0, baseUrl = 'https://identity.test' } = {}) {
  const used = new Set();
  const calls = [];
  let sessions = 0;

  return {
    calls,
    authorizationUrl({ provider, state, redirectUri }) {
      calls.push(['authorizationUrl', { provider, state, redirectUri }]);
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: 'client_memory',
        redirect_uri: redirectUri,
        provider: provider === undefined ? 'authkit' : providers[provider],
        state
      });
      return baseUrl + '/user_management/authorize?' + query;
    },

    async exchangeCode(code) {
      calls.push(['exchangeCode', code]);
      const [kind, value] = String(code).split('.');
      if (kind === 'fail') {
        const status = Number(value) || 500;
        if (status >= 400 && status < 500) {
          return { ok: false, reason: 'invalid_code', durationMs: waitMs };
        }
        return { ok: false, reason: 'unavailable', cause: { status }, durationMs: waitMs };
      }
      if (kind === 'slow' && Number(value) >= timeoutMs) {
        return {
          ok: false,
          reason: 'unavailable',
          cause: { error: new Error('The operation was aborted due to timeout') },
          durationMs: timeoutMs
        };
      }
      if (used.has(code)) {
        return { ok: false, reason: 'invalid_code', durationMs: waitMs };
      }
      let profile = null;
      try {
        profile = kind === 'slow'
          ? { email: 'slow-' + crypto.randomBytes(4).toString('hex') + '@test.example' }
          : JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      } catch (err) {
        profile = null;
      }
      if ((kind !== 'user' && kind !== 'slow') || !profile || typeof profile.email !== 'string') {
        return { ok: false, reason: 'invalid_code', durationMs: waitMs };
      }
      used.add(code);
      let duration = waitMs;
      if (realWaitMs > 0) {
        const start = process.hrtime.bigint();
        await new Promise((r) => setTimeout(r, realWaitMs));
        duration = Number(process.hrtime.bigint() - start) / 1e6;
      }
      const id = profile.id || 'user_mem_' + crypto.createHash('sha256').update(profile.email.toLowerCase()).digest('hex').slice(0, 24);
      return { ok: true, user: { id, email: profile.email }, sessionId: 'session_mem_' + ++sessions, durationMs: duration };
    },

    logoutUrl(sessionId, returnTo) {
      calls.push(['logoutUrl', sessionId, returnTo]);
      return baseUrl + '/user_management/sessions/logout?' + new URLSearchParams({ session_id: sessionId, return_to: returnTo });
    }
  };
}

// The one-time code for a user, in the format both doubles understand.
const userCode = (profile) => 'user.' + Buffer.from(JSON.stringify(profile)).toString('base64url');

module.exports = { createMemoryIdentity, userCode };
