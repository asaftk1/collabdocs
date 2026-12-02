// Metrics module (P3-D1: consolidated, no seam): the only file of the app that imports prom-client (AC5).
// Prometheus metrics (P2-D4, contract C10) behind the approved metrics API (P3-D2). createMetrics was moved
// here from server.js unchanged (3d); the only edit is that the authProvider label value is passed in.
// Names, help texts, labels, buckets and zero-initialised series are unchanged.
const promClient = require('prom-client');

function createMetrics({ authProvider }) {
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
  let connections = () => 0;
  new promClient.Gauge({
    name: 'ws_connections',
    help: 'Open real-time sockets on this replica',
    registers: [registry],
    collect() {
      this.set(connections());
    }
  });
  // Phase 4 (P4-D7b 7b-5, P4-D7c 7c-9): additive, /metrics/prometheus only. Requests waiting for a database
  // connection: above zero for more than short bursts means the pool is too small (P4-D5 Revisit when).
  let poolWaiting = () => 0;
  new promClient.Gauge({
    name: 'db_pool_waiting',
    help: 'Requests waiting for a database connection on this replica',
    registers: [registry],
    collect() {
      this.set(poolWaiting());
    }
  });
  // Phase 4 (P4-D4 4e, P4-D7c 7c-9): 409s of PUT, split by whether the document has collaborators; the CRDT
  // trigger. Fed by recordHttp({ ..., saveConflict: { shared } }) from the access log (4c point 3).
  const saveConflicts = new promClient.Counter({
    name: 'doc_save_conflicts_total',
    help: 'Saves answered 409 (version conflict), by whether the document is shared',
    labelNames: ['shared'],
    registers: [registry]
  });
  // 2f-4 (P2-F1, P2-F3): collaborative editing. Bounded labels only (no document ids).
  const collabCounter = (name, help, labelNames, values) => {
    const c = new promClient.Counter({ name, help, labelNames, registers: [registry] });
    for (const v of values) c.inc({ [labelNames[0]]: v }, 0);
    return c;
  };
  const collabUpdates = collabCounter('collab_updates_total', 'Client updates by result', ['result'],
    ['ok', 'too_large', 'malformed', 'forbidden', 'frozen', 'not_found']);
  // The CollabPersistFailing alert reads result="error" and "frozen".
  const collabPersists = collabCounter('collab_persist_total', 'Persists of collaborative documents by result', ['result'],
    ['ok', 'unchanged', 'noop', 'error', 'frozen']);
  const collabCasRetries = new promClient.Counter({
    name: 'collab_persist_cas_retries_total', help: 'Persist compare-and-set losses that were retried', registers: [registry]
  });
  collabCasRetries.inc(0);
  const collabFrozen = collabCounter('collab_frozen_total', 'Documents frozen for editors, by reason', ['reason'], ['text', 'fragmented']);
  const collabCompactions = collabCounter('collab_compactions_total', 'ydoc compactions by result', ['result'],
    ['compacted', 'skipped_busy', 'skipped_unknown', 'conflict', 'small']);
  const collabResyncs = collabCounter('collab_generation_resync_total', 'Clients that had to resync after a generation change, by kind', ['kind'], []);
  const collabRejected = collabCounter('collab_rejected_total', 'Opens refused, by reason', ['reason'], ['busy', 'cap']);
  const collabPersistBytes = new promClient.Histogram({
    name: 'collab_persist_ydoc_bytes', help: 'Size of the ydoc written by one persist',
    buckets: [1e3, 4e3, 16e3, 64e3, 256e3, 1e6, 4e6, 1e7], registers: [registry]
  });
  let collabOpen = { count: () => 0, bytes: () => 0 };
  new promClient.Gauge({ name: 'collab_open_docs', help: 'Documents open in the collaboration engine on this replica', registers: [registry], collect() { this.set(collabOpen.count()); } });
  new promClient.Gauge({ name: 'collab_open_ydoc_bytes', help: 'Encoded ydoc bytes of the open documents on this replica', registers: [registry], collect() { this.set(collabOpen.bytes()); } });

  for (const shared of ['true', 'false']) saveConflicts.inc({ shared }, 0);
  for (const kind of ['storage', 'unhandled']) appErrors.inc({ kind }, 0);
  for (const result of ['success', 'invalid', 'rejected', 'error']) logins.inc({ result, provider: authProvider }, 0);
  pubsubErrors.inc(0);

  return {
    recordHttp({ method, route, status, seconds, saveConflict }) {
      httpRequests.inc({ method, route, status: String(status) });
      httpDuration.observe({ method, route }, seconds);
      if (saveConflict) {
        saveConflicts.inc({ shared: String(Boolean(saveConflict.shared)) });
      }
    },
    recordLogin(result, seconds) {
      logins.inc({ result, provider: authProvider });
      loginDuration.observe(seconds);
    },
    recordWorkosCall(call, outcome, seconds) {
      workosDuration.observe({ call, outcome }, seconds);
    },
    countError(kind) {
      appErrors.inc({ kind });
    },
    countPubsubError() {
      pubsubErrors.inc();
    },
    collabUpdate: (result) => collabUpdates.inc({ result }),
    collabPersist: (result) => collabPersists.inc({ result }),
    collabCasRetry: () => collabCasRetries.inc(),
    collabFrozen: (reason) => collabFrozen.inc({ reason }),
    collabCompaction: (result) => collabCompactions.inc({ result }),
    collabGenerationResync: (kind) => collabResyncs.inc({ kind }),
    collabRejected: (reason) => collabRejected.inc({ reason }),
    collabPersistBytes: (n) => collabPersistBytes.observe(n),
    collabOpenSource: (source) => { collabOpen = source; },
    connectionSource(fn) {
      connections = fn;
    },
    poolWaitingSource(fn) {
      poolWaiting = fn;
    },
    async render() {
      return { contentType: registry.contentType, body: await registry.metrics() };
    }
  };
}

module.exports = { createMetrics };
