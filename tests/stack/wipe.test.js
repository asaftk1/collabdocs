// Phase 2e-3 (P2-E13, W1): scripts/wipe-data.sh, run exactly as the README says, in the backup service.
// - Without --yes it refuses and changes nothing.
// - With --yes it first writes a readable pg_dump to BACKUP_DIR/manual/ that holds the old rows, then empties
//   documents, sessions and users in one transaction; the schema and schema_migrations stay.
// - The dump restores the old rows (into a scratch database), so the wipe is recoverable.
// - Afterwards the stack works again: a new WorkOS sign-in creates a fresh account.
// Runs on the isolated test stack only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compose, up, baseUrl, backupDir } = require('../helpers/compose');
const { rawCall, register } = require('../helpers/http');

async function psql(sql, db = '"$POSTGRES_DB"') {
  const { stdout } = await compose(['exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d ${db} -At -c "${sql}"`]);
  return stdout.trim();
}

const counts = (db) => psql("SELECT (SELECT count(*) FROM users) || ',' || (SELECT count(*) FROM sessions) || ',' || (SELECT count(*) FROM documents)", db);
const wipe = (args) => compose(['run', '--rm', '--no-deps', '-T', 'backup', 'sh', '/scripts/wipe-data.sh', ...args]);
const manualDir = path.join(backupDir, 'manual');

test('wipe-data.sh: refuses without --yes; with --yes it backs up first, then empties users, sessions and documents', { timeout: 300000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'before the wipe' }, cookie: user.cookie })).body;
  const before = (await counts()).split(',').map(Number);
  assert.ok(before[0] >= 1 && before[1] >= 1 && before[2] >= 1, 'there is data to wipe: ' + before);
  const migrations = await psql('SELECT count(*) FROM schema_migrations');
  const dumpsBefore = fs.existsSync(manualDir) ? fs.readdirSync(manualDir) : [];

  await assert.rejects(wipe([]), /refusing to run without --yes/);
  assert.deepEqual((await counts()).split(',').map(Number), before, 'nothing changed without --yes');

  const { stdout } = await wipe(['--yes']);
  assert.match(stdout, /backup written: \/backups\/manual\/collabdocs-pre-wipe-\d{8}T\d{6}Z\.dump/);
  const dumps = fs.readdirSync(manualDir).filter((f) => !dumpsBefore.includes(f));
  assert.equal(dumps.length, 1, 'one new dump: ' + dumps);
  assert.match(dumps[0], /^collabdocs-pre-wipe-\d{8}T\d{6}Z\.dump$/, 'no temporary file left behind');

  assert.equal(await counts(), '0,0,0', 'users, sessions and documents are empty');
  assert.equal(await psql('SELECT count(*) FROM schema_migrations'), migrations, 'migrations are kept');
  assert.equal(await psql("SELECT count(*) FROM information_schema.tables WHERE table_name IN ('users', 'sessions', 'documents')"), '3', 'tables are kept');
  assert.equal((await rawCall(baseUrl, 'GET', '/api/auth/me', { cookie: user.cookie })).status, 401, 'the old session is gone');

  // The dump holds the old rows: restore it into a scratch database and count.
  await psql('DROP DATABASE IF EXISTS wipe_check');
  await psql('CREATE DATABASE wipe_check');
  try {
    await compose(['run', '--rm', '--no-deps', '-T', 'backup', 'sh', '-c', `pg_restore --no-owner -d wipe_check /backups/manual/${dumps[0]}`]);
    const restored = (await counts('wipe_check')).split(',').map(Number);
    assert.equal(restored[0], before[0], 'users restored');
    assert.equal(restored[1], 0, 'session rows are not in the dump (P2-S9 V4)');
    assert.equal(restored[2], before[2], 'documents restored');
    assert.equal(await psql(`SELECT title FROM documents WHERE id = '${doc.id}'`, 'wipe_check'), 'before the wipe');
  } finally {
    await psql('DROP DATABASE IF EXISTS wipe_check');
  }

  // The stack keeps working: the next sign-in creates a fresh account.
  const fresh = await register(baseUrl);
  assert.equal((await rawCall(baseUrl, 'GET', '/api/docs', { cookie: fresh.cookie })).status, 200);
});
