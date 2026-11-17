// Operations routes: /healthz, the JSON /metrics, and /metrics/prometheus (internal only, C10).
// /healthz is outside the error mapper: it has its own 503 body (P3-D3).

// Health: 200 only if the database answers SELECT 1 within the timeout, otherwise 503 (D5, FR4).
const healthTimeoutMs = 1000;

// TEMPORARY (3a): /healthz still uses the raw pg pool; it moves behind the storage ping() in 3b.
function registerOpsRoutes(app, { pool, metrics, stats, instance, startedAt, now }) {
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
    const { requests, latencyMs } = stats.snapshot();
    res.json({
      instance,
      uptimeSeconds: Math.floor((now() - startedAt) / 1000),
      requests,
      latencyMs
    });
  });

  app.get('/metrics/prometheus', async (req, res) => {
    const { contentType, body } = await metrics.render();
    res.set('Content-Type', contentType);
    res.end(body);
  });
}

module.exports = { registerOpsRoutes };
