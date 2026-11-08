const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const port = process.env.PORT || 3000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxVersion = 2147483647; // Postgres integer upper bound

// Phase 1: handlers use the pg driver directly (no storage abstraction until Phase 3).
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 2000
});
pool.on('error', (err) => logError('idle database client error', err));

const instance = process.env.INSTANCE_NAME || 'local';
const startedAt = Date.now();

// Structured logging: one JSON object per line on stdout.
function log(level, fields) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, instance, ...fields }));
}

function logError(msg, err) {
  log('error', { msg, error: err && err.message });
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

const probePaths = new Set(['/healthz', '/metrics']);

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

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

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
      logError('storage error', err);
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
    'SELECT id, title, updated_at FROM documents ORDER BY updated_at DESC'
  );
  res.json(rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at.toISOString() })));
}));

app.post('/api/docs', handle(async (req, res) => {
  const title = req.body && typeof req.body.title === 'string' ? req.body.title.trim() : '';
  if (!title) {
    return res.status(400).json({ error: 'Title is required' });
  }
  const { rows } = await pool.query(
    'INSERT INTO documents (id, title) VALUES ($1, $2) RETURNING *',
    [crypto.randomUUID(), title]
  );
  res.status(201).json(toDoc(rows[0]));
}));

app.get('/api/docs/:id', checkId, handle(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM documents WHERE id = $1', [req.params.id]);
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
  // One atomic conditional write: applies only if the stored version matches (D2b).
  const updated = await pool.query(
    'UPDATE documents SET content = $1, version = version + 1, updated_at = now() ' +
      'WHERE id = $2 AND version = $3 RETURNING *',
    [body.content, req.params.id, body.version]
  );
  if (updated.rows.length === 1) {
    return res.json(toDoc(updated.rows[0]));
  }
  const current = await pool.query('SELECT version FROM documents WHERE id = $1', [req.params.id]);
  if (current.rows.length === 0) {
    return res.status(404).json({ error: 'Document not found' });
  }
  res.status(409).json({ error: 'Version conflict', currentVersion: current.rows[0].version });
}));

const server = app.listen(port, () => {
  log('info', { msg: 'CollabDocs running', port: Number(port) });
});

process.on('SIGTERM', () => {
  log('info', { msg: 'shutting down' });
  server.close(() => {
    pool.end().then(() => process.exit(0), () => process.exit(1));
  });
});
