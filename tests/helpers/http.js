// API_URLS: comma-separated base URLs, one per replica (used for racing writes).
// API_BASE: the single entry point (nginx) used for everything else; defaults to the first replica URL.
//
// Phase 2: every document endpoint needs a session cookie. A client created with api(base) logs in
// lazily: on its first call it registers a fresh random user through `base` and keeps that user's
// cookie. The shared `client` and `clients` of this module use ONE user per test process (the same
// cookie on the nginx entry point and on each replica path, because sessions live in Postgres).
// Use api(base, { auth: 'none' }) for an anonymous client, api(base, { cookie }) for a fixed cookie,
// and newUser() for a second, independent user.
const crypto = require('node:crypto');

const urls = (process.env.API_URLS || 'http://localhost:3000')
  .split(',')
  .map((u) => u.trim().replace(/\/$/, ''));
const entry = process.env.API_BASE ? process.env.API_BASE.replace(/\/$/, '') : urls[0];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One HTTP call. Returns { status, body (parsed JSON or null), headers }.
async function rawCall(base, method, path, { body, rawBody, cookie, headers = {} } = {}) {
  const options = { method, headers: { ...headers } };
  if (rawBody !== undefined) {
    options.headers['content-type'] = options.headers['content-type'] || 'application/json';
    options.body = rawBody;
  } else if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (cookie) {
    options.headers.cookie = cookie;
  }
  const res = await fetch(base + path, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (err) {
    // non-JSON body; leave json as null
  }
  return { status: res.status, body: json, headers: res.headers };
}

// The "sid=..." part of a Set-Cookie header, or null.
function sessionCookie(headers) {
  const setCookie = headers.get('set-cookie');
  const match = setCookie && setCookie.match(/(?:^|,\s*)(sid=[^;]*)/);
  return match ? match[1] : null;
}

function randomEmail() {
  return 'user-' + crypto.randomBytes(6).toString('hex') + '@test.example';
}

const testPassword = 'correct horse battery';

// Registers a new user through `base`. The nginx rate limit on auth endpoints can answer 429 when
// many test processes register at once; that is retried with a short backoff.
async function register(base, email = randomEmail(), password = testPassword) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const res = await rawCall(base, 'POST', '/api/auth/register', { body: { email, password } });
    if (res.status === 429) {
      await sleep(250 + Math.random() * 250);
      continue;
    }
    if (res.status !== 201) {
      throw new Error('register failed: ' + res.status + ' ' + JSON.stringify(res.body));
    }
    return { id: res.body.id, email, password, cookie: sessionCookie(res.headers) };
  }
  throw new Error('register: still rate limited after 40 attempts');
}

const sessions = new Map(); // session key -> Promise<cookie>

// options.auth: 'auto' (default) or 'none'; options.cookie: a fixed cookie string;
// options.sessionKey / options.registerBase: share one lazily registered user between clients.
function api(base, options = {}) {
  const key = options.sessionKey || base;
  const registerBase = options.registerBase || base;
  async function cookie() {
    if (options.cookie !== undefined) {
      return options.cookie;
    }
    if (options.auth === 'none') {
      return null;
    }
    if (!sessions.has(key)) {
      sessions.set(key, register(registerBase).then((u) => u.cookie));
    }
    return sessions.get(key);
  }
  const call = async (method, path, body, rawBody) =>
    rawCall(base, method, path, { body, rawBody, cookie: await cookie() });
  return {
    base,
    cookie,
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    put: (path, body) => call('PUT', path, body),
    del: (path) => call('DELETE', path),
    raw: (method, path, opts = {}) => rawCall(base, method, path, opts)
  };
}

const shared = { sessionKey: 'default', registerBase: entry };
const clients = urls.map((u) => api(u, shared));
const client = api(entry, shared);

// A fresh, independent user: a client on the entry point and one per replica path, all with its cookie.
async function newUser(base = entry) {
  const user = await register(base);
  return {
    ...user,
    client: api(base, { cookie: user.cookie }),
    clients: urls.map((u) => api(u, { cookie: user.cookie }))
  };
}

module.exports = { clients, client, api, newUser, register, rawCall, sessionCookie, randomEmail, testPassword, entry };
