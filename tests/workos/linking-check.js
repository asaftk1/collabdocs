// Manual helper for the P2-E7 (b) Google linking check (sub-phase 2e-1). Not run by any npm script.
// Question: when an existing (imported) email/password user later signs in with Google using the same
// email, does WorkOS return the SAME WorkOS user (linked) or a different one?
//
// Usage (from the project root; WorkOS staging keys in .env):
//   node --env-file=.env tests/workos/linking-check.js import <email> verified|unverified
//   node --env-file=.env tests/workos/linking-check.js import-with-password <email>      (check c, P2-E11)
//   node --env-file=.env tests/workos/linking-check.js password-login <email> <password> (check c, P2-E11)
//   node --env-file=.env tests/workos/linking-check.js google-url
//   node --env-file=.env tests/workos/linking-check.js exchange <code>
//   node --env-file=.env tests/workos/linking-check.js users <email>
//   node --env-file=.env tests/workos/linking-check.js delete <email>
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { toWorkosPhc } = require('../../scripts/workos-hash');

const API = process.env.WORKOS_API_URL || 'https://api.workos.com';
const apiKey = process.env.WORKOS_API_KEY;
const clientId = process.env.WORKOS_CLIENT_ID;
const redirectUri = 'http://localhost:3000/api/auth/callback';

async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, json: { raw: text } };
  }
}

async function usersByEmail(email) {
  const r = await api('GET', '/user_management/users?email=' + encodeURIComponent(email.toLowerCase()));
  return r.json.data || [];
}

const commands = {
  // Imports the user exactly as the 2e-3 import would: a custom-auth scrypt hash (of a random password
  // nobody needs; the check signs in with Google only).
  async import(email, mode) {
    if (!email || !['verified', 'unverified'].includes(mode)) throw new Error('usage: import <email> verified|unverified');
    const salt = crypto.randomBytes(16);
    const key = await promisify(crypto.scrypt)(crypto.randomBytes(16).toString('hex'), salt, 64, { N: 16384, r: 8, p: 1 });
    const hash = ['scrypt', 16384, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    const r = await api('POST', '/user_management/users', {
      email,
      password_hash: toWorkosPhc(hash),
      password_hash_type: 'scrypt',
      email_verified: mode === 'verified'
    });
    if (r.status !== 201) throw new Error('create failed: ' + r.status + ' ' + JSON.stringify(r.json));
    console.log(`IMPORTED  id=${r.json.id}  email_verified=${r.json.email_verified}`);
  },
  // Check (c), P2-E11: the same import, but with a throwaway password that is printed, so it can be
  // tried again after a Google sign-in has linked the user. It is a staging test password only.
  async 'import-with-password'(email) {
    if (!email) throw new Error('usage: import-with-password <email>');
    const password = 'Throwaway-' + crypto.randomBytes(9).toString('base64url');
    const salt = crypto.randomBytes(16);
    const key = await promisify(crypto.scrypt)(password, salt, 64, { N: 16384, r: 8, p: 1 });
    const hash = ['scrypt', 16384, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    const r = await api('POST', '/user_management/users', {
      email,
      password_hash: toWorkosPhc(hash),
      password_hash_type: 'scrypt',
      email_verified: false
    });
    if (r.status !== 201) throw new Error('create failed: ' + r.status + ' ' + JSON.stringify(r.json));
    console.log(`IMPORTED  id=${r.json.id}  email_verified=${r.json.email_verified}`);
    console.log(`THROWAWAY PASSWORD (staging test only): ${password}`);
  },
  async 'password-login'(email, password) {
    if (!email || !password) throw new Error('usage: password-login <email> <password>');
    const r = await api('POST', '/user_management/authenticate', {
      client_id: clientId,
      client_secret: apiKey,
      grant_type: 'password',
      email,
      password
    });
    if (r.status === 200) console.log(`PASSWORD LOGIN ACCEPTED  id=${r.json.user.id}  email_verified=${r.json.user.email_verified}`);
    else console.log(`PASSWORD LOGIN REFUSED  status=${r.status}  code=${r.json.code || r.json.error}`);
  },
  async 'google-url'() {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      provider: 'GoogleOAuth',
      state: crypto.randomBytes(8).toString('hex')
    });
    console.log(API + '/user_management/authorize?' + q);
  },
  async exchange(code) {
    if (!code) throw new Error('usage: exchange <code>');
    const r = await api('POST', '/user_management/authenticate', {
      client_id: clientId,
      client_secret: apiKey,
      grant_type: 'authorization_code',
      code
    });
    if (r.status !== 200) {
      console.log(`EXCHANGE FAILED  status=${r.status}  code=${r.json.code || r.json.error}  ${r.json.message || r.json.error_description || ''}`);
      return;
    }
    console.log(`GOOGLE SIGN-IN  id=${r.json.user.id}  email=${r.json.user.email}  method=${r.json.authentication_method}`);
    const all = await usersByEmail(r.json.user.email);
    console.log(`USERS WITH THIS EMAIL: ${all.length}  ids=${all.map((u) => u.id).join(',')}`);
  },
  async users(email) {
    const all = await usersByEmail(email);
    for (const u of all) console.log(`id=${u.id}  email_verified=${u.email_verified}  created_at=${u.created_at}`);
    if (!all.length) console.log('no users with this email');
  },
  async delete(email) {
    for (const u of await usersByEmail(email)) {
      const r = await api('DELETE', '/user_management/users/' + u.id);
      console.log(`DELETED id=${u.id} -> ${r.status}`);
    }
  }
};

(async () => {
  if (!apiKey || !clientId) throw new Error('WORKOS_API_KEY and WORKOS_CLIENT_ID must be set (use --env-file=.env)');
  const [cmd, ...args] = process.argv.slice(2);
  if (!commands[cmd]) throw new Error('commands: ' + Object.keys(commands).join(', '));
  await commands[cmd](...args);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
