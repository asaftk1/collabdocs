const express = require('express');
const { createSessions } = require('./http/middleware/session');
const { requestContext } = require('./http/middleware/request-context');
const { accessLog, createRequestStats } = require('./http/middleware/access-log');
const { requireJson } = require('./http/middleware/require-json');
const { errorMapper } = require('./http/middleware/error-mapper');
const { registerOpsRoutes } = require('./http/routes/ops');
const { registerAuthRoutes } = require('./http/routes/auth');
const { registerDocRoutes } = require('./http/routes/docs');

// createApp(deps) (P3-D5): builds the Express app from dependencies built once by the composition root
// (server.js) or by a test. App modules never read process.env; configuration arrives in deps.config.
//
// deps:
//   config   { instance, staticDir, secureCookie, publicOrigin }
//   log      createLog(...) from src/infrastructure/log.js
//   metrics  recordHttp, recordLogin, recordWorkosCall, countError, render (P3-D2 metrics API)
//   storage     { ping(), close() } for /healthz (src/infrastructure/ports/storage.js)
//   sessions    the SessionRepository, for the session check of the pipeline
//   application the use cases from createApplication (src/application/index.js, P5-D5 W1)
//   auth        the AuthService (src/infrastructure/auth-service.js): login, callback, logout, me
//   clock       optional { now() } in milliseconds; defaults to Date.now (the ops routes' uptime)
// Route handlers receive use cases and services only, never a repository (Phase 5 FR2).
//
// Middleware pipeline (P3-D3), in this order:
//   1 request context (request ID, X-Request-Id header, start time)
//   2 access log, timing and HTTP metrics, on finish
//   3 static files
//   4 per route group: session check (401 -> 503 -> 401), JSON-only (415), body parser
//   5 routes (they throw typed errors)
//   6 error mapper
// Unknown paths keep Express's default 404.
function createApp(deps) {
  const { config, log, metrics, storage, sessions: sessionStore, application, auth } = deps;
  const now = deps.clock ? () => deps.clock.now() : Date.now;
  const startedAt = now();

  const app = express();
  // Exact paths only: "/api/auth/login/" or "/API/AUTH/LOGIN" do not reach a route, so spelling
  // variants cannot slip past the nginx rate limit (security review of 2a).
  app.set('case sensitive routing', true);
  app.set('strict routing', true);

  const stats = createRequestStats();
  const sessions = createSessions({ sessions: sessionStore, secureCookie: config.secureCookie });

  app.use(requestContext({ log }));
  app.use(accessLog({ log, metrics, stats }));
  app.use(express.static(config.staticDir));

  registerOpsRoutes(app, { storage, metrics, stats, instance: config.instance, startedAt, now });
  registerAuthRoutes(app, { auth, sessions });

  // Every document route needs a session, checked before any validation (C1). JSON bodies are parsed
  // after the session check, so a bad body never answers before the 401 of the status order.
  app.use('/api/docs', sessions.requireUser, requireJson, express.json());
  registerDocRoutes(app, { application });

  app.use(errorMapper({ log }));
  return app;
}

module.exports = { createApp };
