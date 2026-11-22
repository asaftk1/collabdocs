// Pipeline step 2 (P3-D3): access log, timing and HTTP metrics, recorded when the response finishes.
// This is the Phase 2 request hook moved intact:
// - requests with an X-Probe header (Docker's and nginx's healthchecks) are neither logged nor counted;
// - /healthz and /metrics are logged but not counted; /metrics/prometheus is neither (scraped every 15 s);
// - route templates are the metric labels (bounded label set);
// - the WorkOS callback reports its login result and the time spent waiting for WorkOS (NFR1, P2-E2).
// The access line keeps exactly its seven keys (ts, level, instance, method, path, status, durationMs): it is
// written with the unbound logger, so no request ID is added to it (P3-C).

const probePaths = new Set(['/healthz', '/metrics', '/metrics/prometheus']);
const uuidSegment = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/i;

// In-process numbers behind the JSON /metrics, per replica; they reset when the process restarts.
const latencyWindowSize = 1000;

function createRequestStats() {
  const latencies = [];
  let latencyIndex = 0;
  let total = 0;
  let errors = 0;
  return {
    record(status, ms) {
      total++;
      if (status >= 500) {
        errors++;
      }
      if (latencies.length < latencyWindowSize) {
        latencies.push(ms);
      } else {
        latencies[latencyIndex] = ms;
        latencyIndex = (latencyIndex + 1) % latencyWindowSize;
      }
    },
    // Overall p95 (nearest rank) over the sliding window of the most recent requests.
    snapshot() {
      let p95 = null;
      if (latencies.length > 0) {
        const sorted = [...latencies].sort((a, b) => a - b);
        p95 = Math.round(sorted[Math.ceil(0.95 * sorted.length) - 1] * 10) / 10;
      }
      return { requests: { total, errors }, latencyMs: { p95, sampleSize: latencies.length } };
    }
  };
}

// The route template keeps the label set small: "/api/docs/:id", never one series per document id.
// Requests answered before routing (the session check's 401/503) are mapped onto the same templates by
// replacing a UUID segment with ":id"; any path that matches no route is "other" (bounded label set).
function createRouteLabel() {
  let routeTemplates = null;
  return (req) => {
    if (req.route) {
      return req.baseUrl + req.route.path;
    }
    if (!routeTemplates) {
      routeTemplates = new Set(req.app._router.stack.filter((layer) => layer.route).map((layer) => layer.route.path));
    }
    const template = req.originalUrl.split('?')[0].replace(uuidSegment, '/:id');
    return routeTemplates.has(template) ? template : 'other';
  };
}

function accessLog({ log, metrics, stats }) {
  const routeLabel = createRouteLabel();
  return (req, res, next) => {
    const start = res.locals.startedAt || process.hrtime.bigint();
    const isInfraProbe = Boolean(req.headers['x-probe']);
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const reqPath = req.originalUrl.split('?')[0];
      if (isInfraProbe) {
        return;
      }
      if (!probePaths.has(reqPath)) {
        stats.record(res.statusCode, ms);
        const http = { method: req.method, route: routeLabel(req), status: res.statusCode, seconds: ms / 1000 };
        // Phase 4 (4c point 3): a PUT answered 409 carries whether the document is shared.
        if (res.locals.saveConflict) {
          http.saveConflict = res.locals.saveConflict;
        }
        metrics.recordHttp(http);
        const result = res.locals.loginResult;
        if (result) {
          metrics.recordLogin(result, Math.max(0, ms - (res.locals.workosMs || 0)) / 1000);
        }
      }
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
  };
}

module.exports = { accessLog, createRequestStats };
