// API_URLS: comma-separated base URLs, one per replica (used for racing writes).
// API_BASE: the single entry point (nginx) used for everything else; defaults to the first replica URL.
const urls = (process.env.API_URLS || 'http://localhost:3000')
  .split(',')
  .map((u) => u.trim().replace(/\/$/, ''));

async function call(base, method, path, body, rawBody) {
  const options = { method, headers: {} };
  if (rawBody !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = rawBody;
  } else if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (err) {
    // non-JSON body; leave json as null
  }
  return { status: res.status, body: json };
}

function api(base) {
  return {
    base,
    get: (path) => call(base, 'GET', path),
    post: (path, body) => call(base, 'POST', path, body),
    put: (path, body) => call(base, 'PUT', path, body)
  };
}

const clients = urls.map(api);
const client = process.env.API_BASE ? api(process.env.API_BASE.replace(/\/$/, '')) : clients[0];

module.exports = { clients, client, api };
