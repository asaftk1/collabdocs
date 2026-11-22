const crypto = require('node:crypto');

// Pipeline step 1 (P3-C, C15): the request ID and the start time.
// An inbound X-Request-Id is reused only if it matches this safe pattern (so nginx or a client can supply
// one later); anything else, including a repeated header, gets a new UUID. The ID goes back in the
// X-Request-Id response header and onto the request's other log lines through res.locals.log.
const safeRequestId = /^[A-Za-z0-9._-]{1,128}$/;

function requestContext({ log }) {
  return (req, res, next) => {
    const inbound = req.headers['x-request-id'];
    const id = typeof inbound === 'string' && safeRequestId.test(inbound) ? inbound : crypto.randomUUID();
    res.locals.requestId = id;
    res.locals.startedAt = process.hrtime.bigint();
    res.locals.log = log.forRequest(id);
    res.setHeader('X-Request-Id', id);
    next();
  };
}

module.exports = { requestContext, safeRequestId };
