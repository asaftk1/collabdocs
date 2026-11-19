// Phase 4b (P4-D7b 7b-3, 7b-4, 7b-5; plan section 7.2): migration 005 on real Postgres, the row lock and
// rollback of changeAccess (tests/contract/postgres-lock.run.js, inside the app image), and the
// db_pool_waiting gauge on /metrics/prometheus.
// The migration runs on a scratch database inside the test stack's Postgres (dropped at the end): 001-004 are
// applied, data is inserted as it could exist before Phase 4, then 005 runs in one transaction, as
// scripts/init-schema.js runs it. SQL is passed base64-encoded, because the helper has no stdin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { compose, up, projectDir } = require('../helpers/compose');

const scratch = 'm005_' + crypto.randomBytes(4).toString('hex');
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

test('migration 005: stops on a stored title that breaks the rule and changes nothing; then backfills; user deletion', { timeout: 5 * 60 * 1000 }, async (t) => {
  await up();
  await main(`CREATE DATABASE ${scratch}`);
  t.after(() => main(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`));
  for (const name of ['001_init.sql', '002_auth.sql', '003_workos.sql', '004_workos_only.sql']) {
    await psql(scratch, migration(name), { single: true });
  }
  const [owner, friend] = [crypto.randomUUID(), crypto.randomUUID()];
  const [fresh, edited, long] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await q(`INSERT INTO users (id, email, workos_user_id) VALUES ('${owner}', 'owner@example.test', 'user_o'), ('${friend}', 'friend@example.test', 'user_f');
    INSERT INTO documents (id, title, owner_id, content, version, updated_at) VALUES
      ('${fresh}', 'fresh', '${owner}', '', 1, '2026-11-01T10:00:00Z'),
      ('${edited}', 'edited', '${owner}', 'text', 3, '2026-11-02T10:00:00Z'),
      ('${long}', repeat('x', 201), '${owner}', '', 1, now());`);

  // 0. A padded title (stored before Phase 4 by hand, not by the app) stops the migration too.
  const padded = crypto.randomUUID();
  await q(`INSERT INTO documents (id, title, owner_id) VALUES ('${padded}', ' padded', '${owner}')`);
  await assert.rejects(psql(scratch, migration('005_domain.sql'), { single: true }), /title rule/);
  await q(`DELETE FROM documents WHERE id = '${padded}'`);

  // 1. The pre-check stops the migration; the transaction leaves the schema and the data as they were.
  await assert.rejects(psql(scratch, migration('005_domain.sql'), { single: true }), /title rule/);
  assert.equal(await q("SELECT count(*) FROM pg_proc WHERE proname = 'title_is_valid'"), '0');
  assert.equal(await q("SELECT to_regclass('document_access') IS NULL AND to_regclass('revisions') IS NULL"), 't');
  assert.equal(await q(`SELECT char_length(title) FROM documents WHERE id = '${long}'`), '201');

  // 2. After the title is fixed, 005 applies: baseline only for version > 1, summary columns, last saver.
  await q(`UPDATE documents SET title = 'shortened' WHERE id = '${long}'`);
  await psql(scratch, migration('005_domain.sql'), { single: true });
  assert.equal(await q('SELECT count(*) FROM revisions'), '1', 'only the document past version 1 gets a baseline');
  assert.equal(
    await q(`SELECT number || '|' || kind || '|' || content || '|' || saved_by || '|' || doc_version || '|' || (created_at = '2026-11-02T10:00:00Z') FROM revisions WHERE document_id = '${edited}'`),
    `1|baseline|text|${owner}|3|true`
  );
  assert.equal(
    await q(`SELECT string_agg(title || ':' || coalesce(last_revision_number::text, '-') || ',' || coalesce(last_revision_version::text, '-') || ',' || coalesce((last_revision_at = updated_at)::text, '-') || ',' || (last_saved_by = owner_id), ' ' ORDER BY title) FROM documents`),
    'edited:1,3,true,true fresh:-,-,-,true shortened:-,-,-,true'
  );
  await assert.rejects(q(`INSERT INTO documents (id, title, owner_id) VALUES ('${crypto.randomUUID()}', ' padded', '${owner}')`), /documents_title_rule/);

  // 3. Deleting a collaborator succeeds (P4-D3 Tradeoff 3): the grant goes, the revision loses its author.
  await q(`INSERT INTO document_access (document_id, user_id, level, granted_at) VALUES ('${edited}', '${friend}', 'editor', now());
    INSERT INTO revisions (document_id, number, content, saved_by, kind, doc_version, created_at) VALUES ('${edited}', 2, 'by friend', '${friend}', 'checkpoint', 3, now());
    UPDATE documents SET last_saved_by = '${friend}' WHERE id = '${edited}';`);
  await q(`DELETE FROM users WHERE id = '${friend}'`);
  assert.equal(await q(`SELECT count(*) FROM document_access WHERE user_id = '${friend}'`), '0');
  assert.equal(await q(`SELECT (saved_by IS NULL)::text FROM revisions WHERE document_id = '${edited}' AND number = 2`), 'true');
  assert.equal(await q(`SELECT (last_saved_by IS NULL)::text FROM documents WHERE id = '${edited}'`), 'true');
});

test('changeAccess on Postgres: waits for the row lock; rolls back when decide throws', { timeout: 5 * 60 * 1000 }, async () => {
  await up();
  const { stdout } = await compose([
    'run', '--rm', '--no-deps', '-T', '-v', projectDir + ':/work:ro', '-w', '/work', '--entrypoint', 'node',
    'app1', '--test', '--test-reporter=tap', 'tests/contract/postgres-lock.run.js'
  ]);
  assert.match(stdout, /^# fail 0$/m, stdout);
  assert.match(stdout, /^# pass 2$/m, stdout);
});

test('db_pool_waiting is exposed on /metrics/prometheus (P4-D7b 7b-5), on both replicas', async () => {
  await up();
  for (const app of ['app1', 'app2']) {
    const { stdout } = await compose(['exec', '-T', app, 'node', '-e',
      "fetch('http://127.0.0.1:3000/metrics/prometheus').then((r) => r.text()).then((t) => process.stdout.write(t))"]);
    assert.match(stdout, /^# TYPE db_pool_waiting gauge$/m, app);
    assert.match(stdout, /^db_pool_waiting \d+$/m, app);
  }
});
