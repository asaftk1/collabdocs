// Identity provider adapter for WorkOS AuthKit (P3-D2, 2A-I; P2-E1, P2-S10 L1: plain fetch, no SDK).
// Implements IdentityProvider (src/infrastructure/ports/identity.js). The only file of the app that calls fetch (AC1).
// It knows the WorkOS URLs, the API key and client id, the provider names, the response shapes and the
// access-token claim; it knows nothing about our sessions, users or cookies. It writes no log line and never
// touches the request or response: failures come back as results (with a cause the handler logs).

// Below nginx's 5 s proxy_read_timeout, so a hung or unreachable WorkOS gives the user the login page with
// "unavailable" instead of an nginx 504 (and nginx does not retry the callback on the other replica).
const workosTimeoutMs = 3000;
// Our provider names -> WorkOS provider names; no name means WorkOS's own hosted page.
const providers = { google: 'GoogleOAuth' };

// A claim of the access token WorkOS returned to us over TLS, server to server. It authorizes nothing:
// only the WorkOS session id ("sid") is read, to build the logout URL later.
function tokenClaim(token, claim) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload[claim] === 'string' && payload[claim].length <= 200 ? payload[claim] : null;
  } catch (err) {
    return null;
  }
}

// options: { apiUrl, apiKey, clientId, metrics, fetchImpl (default: the global fetch) }
function createWorkosProvider({ apiUrl, apiKey, clientId, metrics, fetchImpl = (...args) => fetch(...args) }) {
  // One WorkOS API call with a timeout; its duration is recorded in workos_request_duration_seconds
  // (P2-E2: the part NFR1 leaves out stays visible) and returned. Throws on a network error or timeout.
  async function call(name, method, apiPath, body, timing) {
    const start = process.hrtime.bigint();
    let outcome = 'error';
    try {
      const response = await fetchImpl(apiUrl + apiPath, {
        method,
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(workosTimeoutMs)
      });
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (err) {
        // not JSON; handled through the status
      }
      outcome = String(response.status);
      return { status: response.status, json: parsed };
    } finally {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      timing.ms += ms;
      metrics.recordWorkosCall(name, outcome === 'error' ? 'error' : outcome[0] + 'xx', ms / 1000);
    }
  }

  return {
    authorizationUrl({ provider, state, redirectUri }) {
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        provider: provider === undefined ? 'authkit' : providers[provider],
        state
      });
      return apiUrl + '/user_management/authorize?' + query;
    },

    async exchangeCode(code) {
      const timing = { ms: 0 };
      let exchange;
      try {
        exchange = await call('authenticate', 'POST', '/user_management/authenticate', {
          client_id: clientId,
          client_secret: apiKey,
          grant_type: 'authorization_code',
          code
        }, timing);
      } catch (err) {
        return { ok: false, reason: 'unavailable', cause: { error: err }, durationMs: timing.ms };
      }
      if (exchange.status >= 400 && exchange.status < 500) {
        return { ok: false, reason: 'invalid_code', durationMs: timing.ms };
      }
      const user = exchange.json && exchange.json.user;
      if (exchange.status !== 200 || !user || typeof user.id !== 'string' || typeof user.email !== 'string') {
        return { ok: false, reason: 'unavailable', cause: { status: exchange.status }, durationMs: timing.ms };
      }
      return {
        ok: true,
        user: { id: user.id, email: user.email },
        sessionId: tokenClaim(exchange.json.access_token, 'sid'),
        durationMs: timing.ms
      };
    },

    logoutUrl(sessionId, returnTo) {
      const query = new URLSearchParams({ session_id: sessionId, return_to: returnTo });
      return apiUrl + '/user_management/sessions/logout?' + query;
    }
  };
}

module.exports = { createWorkosProvider };
