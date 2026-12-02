// 2f-2, T-S3 (P2-F1, P2-F3): migration 006 on data that exists before it. Scratch database inside the test
// stack's Postgres (dropped at the end): 001-005 are applied, documents are inserted as the app wrote them,
// then 006 runs in one transaction as scripts/init-schema.js runs it. Nothing a reader sees changes: the same
// content and versions, no ydoc, generation 0; and a content-only write (old code) still works on the new schema.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { compose, up, projectDir } = require('../helpers/compose');

const scratch = 'm006_' + crypto.randomBytes(4).toString('hex');
const migration = (name) => fs.readFileSync(path.join(projectDir, 'db', 'migrations', name), 'utf8');

async function psql(database, sql, { single = false } = {}) {
  const b64 = Buffer.from(sql).toString('base64');
  const flags = '-v ON_ERROR_STOP=1 -At' + (single ? ' -1' : '');
  const { stdout } = await compose(['exec', '-T', 'db', 'sh', '-c',
    `echo ${b64} | base64 -d | psql -U "$POSTGRES_USER" -d ${database} ${flags}`]);
  return stdout.trim();
}
const main = (sql) => psql('"$POSTGRES_DB"', sql);
const q = (sql) => psql(scratch, sql);

test('migration 006: adds ydoc and generation without changing existing documents; old content-only writes still work', { timeout: 5 * 60 * 1000 }, async (t) => {
  await up();
  await main(`CREATE DATABASE ${scratch}`);
  t.after(() => main(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`));
  for (const name of ['001_init.sql', '002_auth.sql', '003_workos.sql', '004_workos_only.sql', '005_domain.sql']) {
    await psql(scratch, migration(name), { single: true });
  }
  const owner = crypto.randomUUID();
  const [empty, edited] = [crypto.randomUUID(), crypto.randomUUID()];
  await q(`INSERT INTO users (id, email, workos_user_id) VALUES ('${owner}', 'owner@example.test', 'user_o');
    INSERT INTO documents (id, title, owner_id, content, version, updated_at) VALUES
      ('${empty}', 'empty', '${owner}', '', 1, '2026-11-01T10:00:00Z'),
      ('${edited}', 'edited', '${owner}', 'some text', 7, '2026-11-02T10:00:00Z');`);
  const before = await q('SELECT string_agg(id || content || version || updated_at, \'|\' ORDER BY id) FROM documents');

  await psql(scratch, migration('006_collab.sql'), { single: true });

  assert.equal(await q('SELECT string_agg(id || content || version || updated_at, \'|\' ORDER BY id) FROM documents'), before, 'existing columns are unchanged');
  assert.equal(await q('SELECT count(*) FROM documents WHERE ydoc IS NULL AND generation = 0'), '2', 'no ydoc, generation 0');
  // The column holds bytes exactly, and a content-only write (the Phase 4-5 code, or old code after a rollback) still works.
  await q(`UPDATE documents SET ydoc = decode('00ff10', 'hex'), generation = generation + 1 WHERE id = '${edited}'`);
  assert.equal(await q(`SELECT encode(ydoc, 'hex') || ':' || generation FROM documents WHERE id = '${edited}'`), '00ff10:1');
  await q(`UPDATE documents SET content = 'old code', version = version + 1 WHERE id = '${edited}'`);
  assert.equal(await q(`SELECT content || ':' || version FROM documents WHERE id = '${edited}'`), 'old code:8');
});
