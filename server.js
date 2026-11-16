const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('redis');
const promClient = require('prom-client');

const app = express();
// Exact paths only: "/api/auth/login/" or "/API/AUTH/LOGIN" do not reach a route, so spelling
// variants cannot slip past the nginx rate limit (security review of 2a).
app.set('case sensitive routing', true);
app.set('strict routing', true);
const port = process.env.PORT || 3000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxVersion = 2147483647; // Postgres integer upper bound

// Phase 1: handlers use the pg driver directly (no storage abstraction until Phase 3).
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 2000
});
pool.on('error', (err) => logError('idle database client error', err, 'storage'));

const instance = process.env.INSTANCE_NAME || 'local';
const startedAt = Date.now();

// ----- Phase 2e: identity provider (P2-E1, P2-E13, P2-S10) -----
// WorkOS AuthKit proves identity (the only login since 2e-3); our own opaque session is created on the
// callback. The provider label of the login metric is kept for the dashboard.
const authProvider = 'workos';
const workos = {
  apiUrl: (process.env.WORKOS_API_URL || 'https://api.workos.com').replace(/\/+$/, ''),
  apiKey: process.env.WORKOS_API_KEY || '',
  clientId: process.env.WORKOS_CLIENT_ID || ''
};
// L4: the addresses WorkOS sends the browser back to come from configuration, never from the Host header.
const publicOrigin = (process.env.PUBLIC_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
// Below nginx's 5 s proxy_read_timeout, so a hung or unreachable WorkOS gives the user the login page with
// "unavailable" instead of an nginx 504 (and nginx does not retry the callback on the other replica).
const workosTimeoutMs = 3000;

function configError() {
  if (!workos.apiKey || !workos.clientId) {
    return 'WORKOS_API_KEY and WORKOS_CLIENT_ID are required';
  }
  try {
    if (new URL(publicOrigin).origin !== publicOrigin) throw new Error();
  } catch (err) {
    return 'PUBLIC_ORIGIN must be an origin such as http://localhost:3000';
  }
  return null;
}

// Structured logging: one JSON object per line on stdout.
function log(level, fields) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, instance, ...fields }));
}

// kind labels app_errors_total (Phase 2c); Redis errors are counted in realtime_pubsub_errors_total instead.
function logError(msg, err, kind) {
  if (kind) {
    appErrors.inc({ kind });
  }
  log('error', { msg, error: err && err.message });
}

// ----- Phase 2c: Prometheus metrics (P2-D4, contract C10) -----
// GET /metrics/prometheus, scraped by Prometheus on the Compose network only (nginx does not expose it).
// Same counting rule as the JSON /metrics: X-Probe requests and the health/metrics paths are not counted.
const registry = new promClient.Registry();
promClient.collectDefaultMetrics({ register: registry });
const httpRequests = new promClient.Counter({
  name: 'http_requests_total',
  help: 'HTTP requests by method, route template and status code',
  labelNames: ['method', 'route', 'status'],
  registers: [registry]
});
const httpDuration = new promClient.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration by method and route template',
  labelNames: ['method', 'route'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2.5, 5],
  registers: [registry]
});
const appErrors = new promClient.Counter({
  name: 'app_errors_total',
  help: 'Errors logged by the app, by kind (storage, unhandled)',
  labelNames: ['kind'],
  registers: [registry]
});
const logins = new promClient.Counter({
  name: 'auth_logins_total',
  help: 'Login attempts by result (success, invalid, rejected, error) and provider (workos)',
  labelNames: ['result', 'provider'],
  registers: [registry]
});
// NFR1 as redefined in P2-E2: for WorkOS logins this is our callback time WITHOUT the WorkOS call.
const loginDuration = new promClient.Histogram({
  name: 'auth_login_duration_seconds',
  help: 'Login duration on our server, excluding WorkOS calls (NFR1: p95 < 200 ms)',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.5, 1],
  registers: [registry]
});
// P2-E2: the excluded part stays visible.
const workosDuration = new promClient.Histogram({
  name: 'workos_request_duration_seconds',
  help: 'Duration of calls to the WorkOS API, by call and outcome',
  labelNames: ['call', 'outcome'],
  buckets: [0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5],
  registers: [registry]
});
const pubsubErrors = new promClient.Counter({
  name: 'realtime_pubsub_errors_total',
  help: 'Redis pub/sub errors: cross-replica real-time delivery degraded (P2-D3)',
  registers: [registry]
});
new promClient.Gauge({
  name: 'ws_connections',
  help: 'Open real-time sockets on this replica',
  registers: [registry],
  collect() {
    this.set(io.of('/').sockets.size);
  }
});
for (const kind of ['storage', 'unhandled']) appErrors.inc({ kind }, 0);
for (const result of ['success', 'invalid', 'rejected', 'error']) logins.inc({ result, provider: authProvider }, 0);
pubsubErrors.inc(0);

// The route template keeps the label set small: "/api/docs/:id", never one series per document id.
// Requests answered before routing (the session check's 401/503) are mapped onto the same templates by
// replacing a UUID segment with ":id"; any path that matches no route is "other" (bounded label set).
let routeTemplates = null;

function routeLabel(req) {
  if (req.route) {
    return req.baseUrl + req.route.path;
  }
  if (!routeTemplates) {
    routeTemplates = new Set(app._router.stack.filter((layer) => layer.route).map((layer) => layer.route.path));
  }
  const template = req.originalUrl.split('?')[0].replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/i, '/:id');
  return routeTemplates.has(template) ? template : 'other';
}


// In-process metrics, per replica; they reset when the process restarts.
// /healthz and /metrics requests are not counted, so probes do not skew the numbers.
const latencyWindowSize = 1000;
const latencies = [];
let latencyIndex = 0;
let requestTotal = 0;
let requestErrors = 0;

function recordRequest(status, ms) {
  requestTotal++;
  if (status >= 500) {
    requestErrors++;
  }
  if (latencies.length < latencyWindowSize) {
    latencies.push(ms);
  } else {
    latencies[latencyIndex] = ms;
    latencyIndex = (latencyIndex + 1) % latencyWindowSize;
  }
}

// Overall p95 (nearest rank) over the sliding window of the most recent requests.
function p95() {
  if (latencies.length === 0) {
    return null;
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(0.95 * sorted.length) - 1] * 10) / 10;
}

const probePaths = new Set(['/healthz', '/metrics', '/metrics/prometheus']);

app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  // Docker's and nginx's own healthchecks send an X-Probe header. They are neither logged nor
  // counted, so they do not flood the log or skew the metrics. Calls by an operator (curl on
  // /healthz or /metrics) have no such header and stay visible in the log.
  const isInfraProbe = Boolean(req.headers['x-probe']);
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const reqPath = req.originalUrl.split('?')[0];
    if (isInfraProbe) {
      return;
    }
    if (!probePaths.has(reqPath)) {
      recordRequest(res.statusCode, ms);
      const route = routeLabel(req);
      httpRequests.inc({ method: req.method, route, status: String(res.statusCode) });
      httpDuration.observe({ method: req.method, route }, ms / 1000);
      // The WorkOS callback sets its result itself (it always answers with a redirect) and reports
      // the time spent waiting for WorkOS, which NFR1 leaves out (P2-E2).
      const result = res.locals.loginResult;
      if (result) {
        logins.inc({ result, provider: authProvider });
        loginDuration.observe(Math.max(0, ms - (res.locals.workosMs || 0)) / 1000);
      }
    }
    // Prometheus scrapes every 15 s per replica; they are not logged (like X-Probe requests).
    if (reqPath === '/metrics/prometheus') {
      return;
    }
    log(res.statusCode >= 500 ? 'error' : 'info', {
      method: req.method,
      path: reqPath,
      status: res.statusCode,
      durationMs: Math.round(ms * 10) / 10
    });
  });
  next();
});

// Health: 200 only if the database answers SELECT 1 within the timeout, otherwise 503 (D5, FR4).
const healthTimeoutMs = 1000;

app.get('/healthz', async (req, res) => {
  let timer;
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('health check timed out')), healthTimeoutMs);
      })
    ]);
    res.json({ status: 'ok', instance });
  } catch (err) {
    res.status(503).json({ status: 'unavailable', instance });
  } finally {
    clearTimeout(timer);
  }
});

app.get('/metrics', (req, res) => {
  res.json({
    instance,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    requests: { total: requestTotal, errors: requestErrors },
    latencyMs: { p95: p95(), sampleSize: latencies.length }
  });
});

app.get('/metrics/prometheus', async (req, res) => {
  res.set('Content-Type', registry.contentType);
  res.end(await registry.metrics());
});

app.use(express.static(path.join(__dirname, 'public')));
// JSON bodies are parsed per route group, after the session check (so a bad body never answers
// before the 401 of the status order).
const json = express.json();

// ----- Phase 2a: sessions (P2-D2, P2-D2b) -----
// Opaque server sessions: a random 32-byte token in an HttpOnly cookie; only its SHA-256 hash is
// stored in Postgres. No passwords are stored here: WorkOS proves identity (P2-E13).
const sessionMaxAgeSeconds = 7 * 24 * 60 * 60;
const tokenPattern = /^[0-9a-f]{64}$/;
// ASCII only, so JavaScript's and Postgres's lower() always agree (the users.email CHECK).
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const AUTH_REQUIRED = { error: 'Authentication required' };
const STORAGE_UNAVAILABLE = { error: 'Storage unavailable' };
// Only the cookie flag needs TLS; the stack serves plain HTTP (TLS is a recorded known gap).
const secureCookie = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// The value of the one cookie called `name`, or null when there is none or more than one is sent
// (a planted second cookie must not choose the value).
function readCookie(req, name) {
  const header = req.headers.cookie || '';
  const values = [];
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      values.push(rest.join('='));
    }
  }
  return values.length === 1 ? values[0] : null;
}

// The session token, or null when there is none, it is malformed, or more than one sid cookie is sent.
function readToken(req) {
  const value = readCookie(req, 'sid');
  return value !== null && tokenPattern.test(value) ? value : null;
}

// workosSessionId: the WorkOS session behind this one (WorkOS logins only), for the logout URL (C14).
async function startSession(res, userId, workosSessionId = null) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at, workos_session_id) ' +
      'VALUES ($1, $2, now() + make_interval(secs => $3), $4)',
    [sha256(token), userId, sessionMaxAgeSeconds, workosSessionId]
  );
  res.append('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionMaxAgeSeconds}${secureCookie}`);
}

function clearSessionCookie(res) {
  res.append('Set-Cookie', `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie}`);
}

// Status order (P2-D2b): 1. no or malformed cookie -> 401 without the database;
// 2. the session lookup fails -> 503; 3. no valid session -> 401; 4. then the route itself.
async function requireUser(req, res, next) {
  const token = readToken(req);
  if (!token) {
    return res.status(401).json(AUTH_REQUIRED);
  }
  let rows;
  try {
    ({ rows } = await pool.query(
      'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()',
      [sha256(token)]
    ));
  } catch (err) {
    logError('storage error', err, 'storage');
    return res.status(503).json(STORAGE_UNAVAILABLE);
  }
  if (rows.length === 0) {
    return res.status(401).json(AUTH_REQUIRED);
  }
  req.userId = rows[0].user_id;
  next();
}

// POST and PUT must be JSON (CSRF hardening, P2-D2b): a cross-site HTML form cannot send it.
// This includes logout, so a cross-site form cannot log a user out.
function requireJson(req, res, next) {
  if ((req.method === 'POST' || req.method === 'PUT') && !req.is('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json' });
  }
  next();
}

// ----- WorkOS sign-in (P2-E1, C12, C13; the only login since 2e-3, P2-E13) -----
// POST /api/auth/register and POST /api/auth/login do not exist (C11).
// The browser signs in on WorkOS's hosted page; WorkOS sends it back to the callback with a one-time
// code; the code is exchanged server to server; then OUR session is created exactly as before.
// WorkOS tokens are never used to authorize our requests.

const stateCookie = 'wos_state';
const stateMaxAgeSeconds = 600;
const statePattern = /^[0-9a-f]{32}$/;
const providers = { google: 'GoogleOAuth' };

// Only a same-origin return path is accepted (the same rule as the login page's nextPath()).
function safeNext(value) {
  if (typeof value !== 'string' || !value) {
    return '/';
  }
  try {
    const target = new URL(value, publicOrigin);
    return target.origin === publicOrigin ? target.pathname + target.search + target.hash : '/';
  } catch (err) {
    return '/';
  }
}

// One WorkOS API call with a timeout; its duration is recorded and added to res.locals.workosMs, so the
// login histogram can leave it out (P2-E2). Throws on a network error or timeout.
async function workosCall(res, call, method, apiPath, body) {
  const start = process.hrtime.bigint();
  let outcome = 'error';
  try {
    const response = await fetch(workos.apiUrl + apiPath, {
      method,
      headers: { Authorization: 'Bearer ' + workos.apiKey, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(workosTimeoutMs)
    });
    let parsed = null;
    try {
      parsed = await response.json();
    } catch (err) {
      // not JSON; handled by the caller through the status
    }
    outcome = String(response.status);
    return { status: response.status, json: parsed };
  } finally {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    res.locals.workosMs = (res.locals.workosMs || 0) + ms;
    workosDuration.observe({ call, outcome: outcome === 'error' ? 'error' : outcome[0] + 'xx' }, ms / 1000);
  }
}

// A claim of the access token WorkOS returned to us over TLS, server to server. It authorizes nothing
// here: only the WorkOS session id ("sid") is read, to build the logout URL later.
function tokenClaim(token, claim) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload[claim] === 'string' && payload[claim].length <= 200 ? payload[claim] : null;
  } catch (err) {
    return null;
  }
}

// L3 as simplified in 2e-3 (W2): by WorkOS id, else a new row. Every row has a WorkOS id, so an email
// is never used to attach an account. Returns null when the email already belongs to another WorkOS
// user (account_conflict; users.email is unique).
async function mapWorkosUser(workosUserId, email) {
  const byId = await pool.query('SELECT id FROM users WHERE workos_user_id = $1', [workosUserId]);
  if (byId.rows.length) {
    return byId.rows[0].id;
  }
  const created = await pool.query(
    'INSERT INTO users (id, email, workos_user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id',
    [crypto.randomUUID(), email, workosUserId]
  );
  if (created.rows.length) {
    return created.rows[0].id;
  }
  // A concurrent first login of the same WorkOS user may have created the row a moment ago.
  const again = await pool.query('SELECT id FROM users WHERE workos_user_id = $1', [workosUserId]);
  return again.rows.length ? again.rows[0].id : null;
}

// C12: GET /api/auth/login[?provider=google][&next=<same-origin path>] -> 302 to WorkOS.
app.get('/api/auth/login', (req, res) => {
  const provider = req.query.provider === undefined ? 'authkit' : providers[req.query.provider];
  if (!provider) {
    return res.status(400).json({ error: 'Unknown provider' });
  }
  const state = crypto.randomBytes(16).toString('hex');
  const next = Buffer.from(safeNext(req.query.next)).toString('base64url');
  res.append(
    'Set-Cookie',
    `${stateCookie}=${state}.${next}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=${stateMaxAgeSeconds}${secureCookie}`
  );
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: workos.clientId,
    redirect_uri: publicOrigin + '/api/auth/callback',
    provider,
    state
  });
  res.redirect(302, workos.apiUrl + '/user_management/authorize?' + query);
});

// C13: GET /api/auth/callback?code&state -> our session cookie and 302 to the return path; on a bad
// state or code, or when WorkOS fails, 302 to /login.html?error=<reason> with no session; 503 when
// the database is unavailable.
app.get('/api/auth/callback', handle(async (req, res) => {
  res.locals.loginResult = 'error'; // until the outcome is known (a thrown storage error stays "error")
  res.append('Set-Cookie', `${stateCookie}=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0${secureCookie}`);
  const fail = (reason, result) => {
    res.locals.loginResult = result;
    res.redirect(302, '/login.html?error=' + reason);
  };
  const { code, state } = req.query;
  const saved = readCookie(req, stateCookie);
  const [savedState, savedNext] = saved ? saved.split('.') : [];
  if (typeof req.query.error === 'string' && typeof code !== 'string') {
    return fail('cancelled', 'rejected'); // the user cancelled on WorkOS's page, or WorkOS refused
  }
  if (typeof code !== 'string' || !code || code.length > 512 || typeof state !== 'string' ||
      !statePattern.test(state) || !savedState ||
      !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(savedState.padEnd(32).slice(0, 32)))) {
    return fail('invalid_state', 'invalid');
  }
  // The database first: when it is down the answer is 503 (C13, the status order of P2-D2b), and the
  // one-time code is not spent on a login that could not create a session anyway.
  await pool.query('SELECT 1');
  let exchange;
  try {
    exchange = await workosCall(res, 'authenticate', 'POST', '/user_management/authenticate', {
      client_id: workos.clientId,
      client_secret: workos.apiKey,
      grant_type: 'authorization_code',
      code
    });
  } catch (err) {
    logError('WorkOS unreachable', err);
    return fail('unavailable', 'error');
  }
  if (exchange.status >= 400 && exchange.status < 500) {
    return fail('invalid_code', 'invalid');
  }
  const user = exchange.json && exchange.json.user;
  if (exchange.status !== 200 || !user || typeof user.id !== 'string' || typeof user.email !== 'string') {
    log('error', { msg: 'WorkOS answered with an error', status: exchange.status });
    return fail('unavailable', 'error');
  }
  const email = user.email.trim().toLowerCase();
  if (!emailPattern.test(email) || email.length > 254) {
    return fail('unsupported_email', 'rejected'); // ASCII emails only (P2-S5 A3)
  }
  const userId = await mapWorkosUser(user.id, email);
  if (!userId) {
    return fail('account_conflict', 'rejected');
  }
  await pool.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [userId]);
  await startSession(res, userId, tokenClaim(exchange.json.access_token, 'sid'));
  res.locals.loginResult = 'success';
  let next = '/';
  try {
    next = safeNext(Buffer.from(savedNext || '', 'base64url').toString('utf8'));
  } catch (err) {
    // keep "/"
  }
  res.redirect(302, next);
}));

app.post('/api/auth/logout', requireJson, handle(async (req, res) => {
  // The browser cookie is cleared even if the server-side delete fails (then the answer is 503 and
  // the page tells the user that the session may still be valid on the server).
  clearSessionCookie(res);
  const token = readToken(req);
  let workosSessionId = null;
  if (token) {
    // C7: the session's real-time sockets are closed on every replica (through Redis when it is up).
    io.in('session:' + sha256(token)).disconnectSockets(true);
    const { rows } = await pool.query('DELETE FROM sessions WHERE token_hash = $1 RETURNING workos_session_id', [sha256(token)]);
    workosSessionId = rows.length ? rows[0].workos_session_id : null;
  }
  // C14 (P2-E8): the browser goes on to WorkOS's logout URL, which ends the WorkOS session too, so the
  // next "Sign in" asks for credentials again.
  if (workosSessionId) {
    const query = new URLSearchParams({ session_id: workosSessionId, return_to: publicOrigin + '/login.html' });
    return res.json({ logoutUrl: workos.apiUrl + '/user_management/sessions/logout?' + query });
  }
  res.status(204).end();
}));

app.get('/api/auth/me', requireUser, handle(async (req, res) => {
  const { rows } = await pool.query('SELECT id, email FROM users WHERE id = $1', [req.userId]);
  if (rows.length === 0) {
    return res.status(401).json(AUTH_REQUIRED);
  }
  res.json({ id: rows[0].id, email: rows[0].email });
}));

// Every document route needs a session, checked before any validation (C1).
app.use('/api/docs', requireUser, requireJson, json);

function toDoc(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

// Any failure inside a handler is treated as storage trouble and returned as 503.
function handle(fn) {
  return (req, res) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      logError('storage error', err, 'storage');
      if (!res.headersSent) {
        res.status(503).json({ error: 'Storage unavailable' });
      }
    });
  };
}

function checkId(req, res, next) {
  if (!uuidPattern.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid document id' });
  }
  next();
}

app.get('/api/docs', handle(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, title, updated_at FROM documents WHERE owner_id = $1 ORDER BY updated_at DESC',
    [req.userId]
  );
  res.json(rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at.toISOString() })));
}));

app.post('/api/docs', handle(async (req, res) => {
  const title = req.body && typeof req.body.title === 'string' ? req.body.title.trim() : '';
  if (!title) {
    return res.status(400).json({ error: 'Title is required' });
  }
  const { rows } = await pool.query(
    'INSERT INTO documents (id, title, owner_id) VALUES ($1, $2, $3) RETURNING *',
    [crypto.randomUUID(), title, req.userId]
  );
  res.status(201).json(toDoc(rows[0]));
}));

app.get('/api/docs/:id', checkId, handle(async (req, res) => {
  // Another user's document is answered exactly like a missing one (C3).
  const { rows } = await pool.query('SELECT * FROM documents WHERE id = $1 AND owner_id = $2', [
    req.params.id,
    req.userId
  ]);
  if (rows.length === 0) {
    return res.status(404).json({ error: 'Document not found' });
  }
  res.json(toDoc(rows[0]));
}));

app.put('/api/docs/:id', checkId, handle(async (req, res) => {
  const body = req.body || {};
  if (typeof body.content !== 'string') {
    return res.status(400).json({ error: 'Content must be a string' });
  }
  if (body.version === undefined || body.version === null) {
    return res.status(400).json({ error: 'Version is required' });
  }
  if (!Number.isInteger(body.version) || body.version < 1 || body.version > maxVersion) {
    return res.status(400).json({ error: 'Version must be a positive integer' });
  }
  // One atomic conditional write: applies only if the caller owns the document and the stored
  // version matches (D2b, FR2).
  const updated = await pool.query(
    'UPDATE documents SET content = $1, version = version + 1, updated_at = now() ' +
      'WHERE id = $2 AND owner_id = $3 AND version = $4 RETURNING *',
    [body.content, req.params.id, req.userId, body.version]
  );
  if (updated.rows.length === 1) {
    const doc = toDoc(updated.rows[0]);
    // P2-D3b: peers learn the stored version and the hash of its content (they adopt it only under R6).
    io.to('doc:' + doc.id).emit('saved', { docId: doc.id, version: doc.version, hash: sha256(doc.content) });
    return res.json(doc);
  }
  const current = await pool.query('SELECT version FROM documents WHERE id = $1 AND owner_id = $2', [
    req.params.id,
    req.userId
  ]);
  if (current.rows.length === 0) {
    return res.status(404).json({ error: 'Document not found' });
  }
  res.status(409).json({ error: 'Version conflict', currentVersion: current.rows[0].version });
}));

app.delete('/api/docs/:id', checkId, handle(async (req, res) => {
  const deleted = await pool.query('DELETE FROM documents WHERE id = $1 AND owner_id = $2', [
    req.params.id,
    req.userId
  ]);
  if (deleted.rowCount === 0) {
    return res.status(404).json({ error: 'Document not found' });
  }
  res.status(204).end();
}));

// Malformed JSON and other body-parser errors: a plain JSON 400, never an HTML page with a stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large' });
  }
  logError('unhandled error', err, 'unhandled');
  res.status(500).json({ error: 'Internal error' });
});

// ----- Phase 2b: real-time channel (P2-D3, P2-D3b, P2-D3c, C9) -----
// Socket.IO, websocket transport only (no long-polling, so nginx needs no sticky sessions).
// One room per document ("doc:<id>") and one per session ("session:<token hash>", for logout).
// The server only relays edits; it never applies them. Persistence stays the REST PUT (version/409).
const server = http.createServer(app);
const io = new Server(server, { transports: ['websocket'], pingInterval: 25000, pingTimeout: 20000 });
const hashPattern = /^[0-9a-f]{64}$/;

function rejection(code) {
  const err = new Error(code === 'unavailable' ? 'Storage unavailable' : 'Authentication required');
  err.data = { code };
  return err;
}

// The Origin must be this site (blocks cross-site WebSocket hijacking). nginx passes the browser's
// Host header unchanged on the socket paths, so Origin host and Host must be equal.
function sameOrigin(origin, host) {
  try {
    return Boolean(origin) && new URL(origin).host === host;
  } catch (err) {
    return false;
  }
}

// Handshake, in the REST status order (P2-D2b): bad Origin, no or malformed cookie -> "unauthorized"
// without the database; lookup fails -> "unavailable"; no valid session -> "unauthorized".
io.use(async (socket, next) => {
  const req = socket.request;
  const token = readToken(req);
  if (!token || !sameOrigin(req.headers.origin, req.headers.host)) {
    return next(rejection('unauthorized'));
  }
  const tokenHash = sha256(token);
  let rows;
  try {
    ({ rows } = await pool.query('SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()', [tokenHash]));
  } catch (err) {
    logError('storage error', err, 'storage');
    return next(rejection('unavailable'));
  }
  if (rows.length === 0) {
    return next(rejection('unauthorized'));
  }
  socket.data.userId = rows[0].user_id;
  socket.data.tokenHash = tokenHash;
  next();
});

io.on('connection', (socket) => {
  socket.join('session:' + socket.data.tokenHash);

  // join { docId } -> ack { ok: true } | { error: "not_found" } | { error: "unavailable" }.
  // Ownership and the session are checked again here (AC4): another user's document is "not_found".
  socket.on('join', async (msg, ack) => {
    if (typeof ack !== 'function') {
      return;
    }
    const docId = msg && msg.docId;
    if (typeof docId !== 'string' || !uuidPattern.test(docId)) {
      return ack({ error: 'not_found' });
    }
    try {
      const { rows } = await pool.query(
        'SELECT 1 FROM documents d JOIN sessions s ON s.user_id = d.owner_id ' +
          'WHERE d.id = $1 AND s.token_hash = $2 AND s.expires_at > now()',
        [docId, socket.data.tokenHash]
      );
      if (rows.length === 0) {
        return ack({ error: 'not_found' });
      }
    } catch (err) {
      logError('storage error', err, 'storage');
      return ack({ error: 'unavailable' });
    }
    socket.join('doc:' + docId);
    ack({ ok: true });
  });

  // edit { docId, base, from, to, text }: relayed to the other members of the room, only from a
  // socket that joined it. No database access, so relaying keeps working during a database outage.
  socket.on('edit', (msg) => {
    if (!msg || typeof msg.docId !== 'string' || !socket.rooms.has('doc:' + msg.docId)) {
      return;
    }
    const { docId, base, from, to, text } = msg;
    if (typeof base !== 'string' || !hashPattern.test(base) || !Number.isInteger(from) || !Number.isInteger(to) ||
        from < 0 || to < from || typeof text !== 'string') {
      return;
    }
    socket.to('doc:' + docId).emit('edit', { docId, base, from, to, text });
  });
});

// Session sweep (B2): logout disconnects sockets through Redis, and the handshake checks the session only
// once, so a socket can outlive its session (logout while Redis is down, expiry while connected). Every
// SESSION_SWEEP_MS (default 60 s) each replica checks the sessions of its own sockets with ONE query and
// disconnects the sockets whose session is gone or expired. If the query fails, nobody is disconnected
// (a database outage must not end live editing, P2-D3c).
const sweepMs = Number(process.env.SESSION_SWEEP_MS) || 60000;

async function sweepSessions() {
  const sockets = [...io.of('/').sockets.values()];
  if (sockets.length === 0) {
    return;
  }
  const hashes = [...new Set(sockets.map((s) => s.data.tokenHash))];
  let rows;
  try {
    ({ rows } = await pool.query('SELECT token_hash FROM sessions WHERE token_hash = ANY($1) AND expires_at > now()', [hashes]));
  } catch (err) {
    logError('session sweep skipped', err, 'storage');
    return;
  }
  const live = new Set(rows.map((r) => r.token_hash));
  let closed = 0;
  for (const socket of sockets) {
    if (!live.has(socket.data.tokenHash)) {
      socket.disconnect(true);
      closed++;
    }
  }
  if (closed > 0) {
    log('info', { msg: 'session sweep', disconnected: closed });
  }
}

setInterval(sweepSessions, sweepMs).unref();

// Cross-replica fan-out through Redis pub/sub, as a SOFT dependency (P2-D3): the app starts and serves
// without Redis, local delivery never waits for a publish, and publishes are not queued while Redis is
// down (they fail at once and are counted). Without REDIS_URL (local development) there is no fan-out.
let lastRedisLog = 0;

function setupRedis(url) {
  const reconnectStrategy = (retries) => Math.min(100 * 2 ** retries, 5000) + Math.floor(Math.random() * 250);
  // Publisher: no offline queue, so publishes fail at once while Redis is unreachable; a bounded command
  // queue, so a hung Redis (paused: TCP still accepts data, no replies) cannot grow memory without limit.
  const pub = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1000,
    socket: { reconnectStrategy, connectTimeout: 2000 }
  });
  // Subscriber: keeps its few SUBSCRIBE commands queued until Redis is reachable; it never publishes.
  const sub = createClient({ url, socket: { reconnectStrategy, connectTimeout: 2000 } });
  for (const [role, client] of [['pub', pub], ['sub', sub]]) {
    client.on('error', (err) => {
      pubsubErrors.inc();
      if (Date.now() - lastRedisLog > 10000) {
        lastRedisLog = Date.now();
        logError('redis ' + role + ' error (cross-replica real-time degraded)', err);
      }
    });
    client.on('ready', () => log('info', { msg: 'redis ' + role + ' ready' }));
  }
  // The adapter does not wait for (or catch) its publishes; a rejected publish is counted here
  // instead of becoming an unhandled rejection that would end the process.
  const rawPublish = pub.publish.bind(pub);
  pub.publish = (channel, message) =>
    rawPublish(channel, message).catch(() => {
      pubsubErrors.inc();
    });
  // The adapter does not catch its SUBSCRIBE promises either; a failed one (Redis lost between the
  // command and its reply) is counted and retried, instead of ending the process.
  for (const method of ['subscribe', 'pSubscribe']) {
    const raw = sub[method].bind(sub);
    const call = (...args) =>
      raw(...args).catch(() => {
        pubsubErrors.inc();
        setTimeout(() => call(...args), 1000).unref();
      });
    sub[method] = call;
  }
  pub.connect().catch(() => {});
  sub.connect().catch(() => {});
  // Watchdog: a hung Redis produces no error event, so it is detected by a PING that gets no answer.
  setInterval(async () => {
    if (!pub.isReady) {
      return;
    }
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer to PING within 2 s')), 2000);
    });
    try {
      await Promise.race([pub.ping(), timeout]);
    } catch (err) {
      pub.emit('error', err);
    } finally {
      clearTimeout(timer);
    }
  }, 2000).unref();
  io.adapter(createAdapter(pub, sub));
  return { pub, sub };
}

const startupError = configError();
if (startupError) {
  log('error', { msg: 'invalid configuration: ' + startupError });
  process.exit(1);
}

const redis = process.env.REDIS_URL ? setupRedis(process.env.REDIS_URL) : null;

server.listen(port, () => {
  log('info', {
    msg: 'CollabDocs running',
    port: Number(port),
    realtimeFanout: redis ? 'redis' : 'local only',
    authProvider,
    publicOrigin
  });
});

process.on('SIGTERM', () => {
  log('info', { msg: 'shutting down' });
  // Closes the sockets and the HTTP server.
  io.close(() => {
    pool.end().then(() => process.exit(0), () => process.exit(1));
  });
});
