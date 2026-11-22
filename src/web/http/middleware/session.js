const crypto = require('node:crypto');
const { UnauthenticatedError, toStorageError } = require('../../../infrastructure/errors');

// Sessions (P2-D2, P2-D2b): a random 32-byte token in an HttpOnly cookie; only its SHA-256 hash is stored.
// No passwords are stored here: WorkOS proves identity (P2-E13).
const sessionMaxAgeSeconds = 7 * 24 * 60 * 60;
const tokenPattern = /^[0-9a-f]{64}$/;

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

// sessions: the SessionRepository (src/infrastructure/ports/storage.js).
function createSessions({ sessions, secureCookie }) {
  const cookieSuffix = secureCookie ? '; Secure' : '';

  // workosSessionId: the WorkOS session behind this one, for the logout URL (C14).
  async function startSession(res, userId, workosSessionId = null) {
    const token = crypto.randomBytes(32).toString('hex');
    await sessions.create({ tokenHash: sha256(token), userId, maxAgeSeconds: sessionMaxAgeSeconds, workosSessionId });
    res.append('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionMaxAgeSeconds}${cookieSuffix}`);
  }

  function clearSessionCookie(res) {
    res.append('Set-Cookie', `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${cookieSuffix}`);
  }

  // Status order (P2-D2b): 1. no or malformed cookie -> 401 without the database;
  // 2. the session lookup fails -> 503; 3. no valid session -> 401; 4. then the route itself.
  function requireUser(req, res, next) {
    const token = readToken(req);
    if (!token) {
      return next(new UnauthenticatedError());
    }
    // Inside a promise, so even a synchronous throw becomes a 503, as in Phase 2.
    Promise.resolve().then(() => sessions.findLive(sha256(token))).then(
      (session) => {
        if (!session) {
          return next(new UnauthenticatedError());
        }
        req.userId = session.userId;
        next();
      },
      (err) => next(toStorageError(err))
    );
  }

  return { startSession, clearSessionCookie, requireUser, cookieSuffix };
}

module.exports = { createSessions, readCookie, readToken, sha256, sessionMaxAgeSeconds };
