// Structured logging: one JSON object per line on stdout, keys in the order ts, level, instance, ...
// A logger bound to a request (forRequest) adds its request ID to every line it writes (P3-C). The access
// line is written with the unbound logger, so it keeps exactly its seven keys.
// countError is injected (the metrics module counts app_errors_total{kind}); this file imports no library.

function defaultWrite(line) {
  console.log(line);
}

function createLog({ instance, countError = () => {}, write = defaultWrite, requestId = null }) {
  function log(level, fields) {
    const head = { ts: new Date().toISOString(), level, instance };
    if (requestId) {
      head.requestId = requestId;
    }
    write(JSON.stringify({ ...head, ...fields }));
  }

  // kind labels app_errors_total (storage, unhandled); errors without a kind are logged but not counted.
  log.error = (msg, err, kind) => {
    if (kind) {
      countError(kind);
    }
    log('error', { msg, error: err && err.message });
  };

  log.forRequest = (id) => createLog({ instance, countError, write, requestId: id });

  return log;
}

module.exports = { createLog };
