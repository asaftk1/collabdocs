// Phase 5 AC4 (P5-D3): every DomainError and ApplicationError code maps to exactly one status and body,
// through route() (amendment B1: application errors pass through, not 503) and the error mapper. The
// lists of codes are read from the two error modules, so a new code without a table entry fails here.
// The conflict metric (M1) is set only when the conflict carries `shared` (U4), never for a restore (U13).
// The same answers on every route are proven by tests/api/sharing-rights.test.js (unchanged).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { route, errorMapper } = require('../../src/web/http/middleware/error-mapper');
const { createLog } = require('../../src/infrastructure/log');
const { DomainError, CODES: DOMAIN_CODES } = require('../../src/domain/errors');
const { ApplicationError, CODES: APPLICATION_CODES } = require('../../src/application/errors');

const rule = (message) => [400, { error: message }];
const domain = {
  not_member: [404, { error: 'Document not found' }],
  forbidden: [403, { error: 'Forbidden' }],
  title_required: rule('msg title_required'),
  title_too_long: rule('msg title_too_long'),
  share_with_owner: rule('msg share_with_owner'),
  collaborator_cap: rule('msg collaborator_cap'),
  owner_cannot_leave: rule('msg owner_cannot_leave'),
  cannot_remove_owner: rule('msg cannot_remove_owner'),
  invalid_level: rule('msg invalid_level'),
  no_account: rule('msg no_account'),
  stale_version: [409, { error: 'Version conflict', currentVersion: 3 }],
  limit_reached: [503, { error: 'Storage unavailable' }],
  invalid_stored_state: [500, { error: 'Internal error' }]
};
const application = {
  not_found: [404, { error: 'Document not found' }],
  revision_not_found: [404, { error: 'Revision not found' }],
  conflict: [409, { error: 'Version conflict', currentVersion: 3 }]
};

async function answer(err) {
  const lines = [];
  const app = express();
  let saveConflict;
  app.use((req, res, next) => {
    res.on('finish', () => { saveConflict = res.locals.saveConflict; });
    next();
  });
  app.get('/api/docs/:id', route(async () => { throw err; }));
  app.use(errorMapper({ log: createLog({ instance: 'unit', countError: () => {}, write: (l) => lines.push(JSON.parse(l)) }) }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/docs/d1`);
    const body = await res.json();
    await new Promise((r) => setImmediate(r));
    return { status: res.status, body, saveConflict, lines };
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('AC4: the table covers every domain and application code', () => {
  assert.deepEqual(Object.keys(domain).sort(), [...DOMAIN_CODES].sort());
  assert.deepEqual(Object.keys(application).sort(), [...APPLICATION_CODES].sort());
});

test('AC4: each domain code gives one status and body', async () => {
  for (const [code, expected] of Object.entries(domain)) {
    const err = new DomainError(code, 'msg ' + code, code === 'stale_version' ? { currentVersion: 3 } : undefined);
    const { status, body } = await answer(err);
    assert.deepEqual([status, body], expected, code);
  }
});

test('AC4: each application code gives one status and body (through route(), not 503)', async () => {
  for (const [code, expected] of Object.entries(application)) {
    const { status, body } = await answer(new ApplicationError(code, 'msg', code === 'conflict' ? { currentVersion: 3 } : undefined));
    assert.deepEqual([status, body], expected, code);
  }
});

test('M1: a conflict with shared sets the conflict metric (U4); one without shared (U13) does not', async () => {
  for (const shared of [true, false]) {
    const res = await answer(new ApplicationError('conflict', 'Version conflict', { currentVersion: 3, shared }));
    assert.deepEqual([res.status, res.saveConflict], [409, { shared }]);
  }
  const restore = await answer(new ApplicationError('conflict', 'Version conflict', { currentVersion: 3 }));
  assert.deepEqual([restore.status, restore.saveConflict], [409, undefined]);
});
