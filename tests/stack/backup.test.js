// Backups (D3, item 4C). Not an acceptance criterion; verifies the backup decision.
// The retention and failure tests call scripts/backup.sh --once directly (in a throwaway container
// on the stack network); one test checks that the real `backup` service produces a restorable dump
// without session rows (P2-S6).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compose, run, up, inspect, waitFor, status, env, baseUrl, projectDir, backupDir } = require('../helpers/compose');
const { api } = require('../helpers/http');

const client = api(baseUrl);
const network = env.COMPOSE_PROJECT_NAME + '_default';
const dbUser = 'collabdocs';
const image = 'postgres:16-alpine';
const dumps = (dir, sub) => fs.readdirSync(path.join(dir, sub)).filter((n) => /^collabdocs-.*\.dump$/.test(n)).sort();
const leftovers = (dir) => ['hourly', 'daily'].flatMap((sub) => fs.readdirSync(path.join(dir, sub)).filter((n) => n.startsWith('.tmp-')));

// Runs `backup.sh <mode>` in a throwaway container as the current user, with `dir` as the backup root.
function backupSh(dir, mode, extraEnv = {}) {
  const args = ['run', '--rm', '--user', process.getuid() + ':' + process.getgid(), '--network', network,
    '-e', 'PGHOST=db', '-e', 'PGUSER=' + dbUser, '-e', 'PGPASSWORD=' + env.POSTGRES_PASSWORD, '-e', 'PGDATABASE=collabdocs'];
  for (const [k, v] of Object.entries(extraEnv)) args.push('-e', k + '=' + v);
  args.push('-v', path.join(projectDir, 'scripts', 'backup.sh') + ':/scripts/backup.sh:ro', '-v', dir + ':/backups', image, 'sh', '/scripts/backup.sh', mode);
  return run('docker', args);
}

const sql = (database, query) =>
  compose(['exec', '-T', 'db', 'psql', '-U', dbUser, '-d', database, '-At', '-c', query]).then((r) => r.stdout.trim());

// A fingerprint of all documents: row count and a hash over id, version, title and content.
const fingerprint = (database) =>
  sql(database, "SELECT count(*) || ' ' || coalesce(md5(string_agg(id || ':' || version || ':' || title || ':' || content, ',' ORDER BY id)), '') FROM documents");

test('retention: keeps the 24 newest hourly and 7 newest daily dumps; one dump per UTC day in daily/', async () => {
  await up();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-retention-'));
  try {
    fs.mkdirSync(path.join(dir, 'hourly'));
    fs.mkdirSync(path.join(dir, 'daily'));
    const hourly = [];
    for (let i = 0; i < 30; i++) {
      const t = new Date(Date.UTC(2025, 0, 1, i)).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
      hourly.push('collabdocs-' + t + '.dump');
    }
    const daily = [];
    for (let i = 0; i < 10; i++) {
      daily.push('collabdocs-' + new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10) + '.dump');
    }
    for (const n of hourly) fs.writeFileSync(path.join(dir, 'hourly', n), 'fake');
    for (const n of daily) fs.writeFileSync(path.join(dir, 'daily', n), 'fake');
    fs.writeFileSync(path.join(dir, 'hourly', 'notes.txt'), 'not a dump; must be left alone');

    await backupSh(dir, '--once');
    const h1 = dumps(dir, 'hourly');
    const d1 = dumps(dir, 'daily');
    const realHourly = h1.filter((n) => !hourly.includes(n));
    const realDaily = d1.filter((n) => !daily.includes(n));
    assert.equal(realHourly.length, 1, 'one real hourly dump was written');
    assert.equal(realDaily.length, 1, 'the first dump of the UTC day was copied to daily/');
    assert.deepEqual(h1, [...hourly.slice(7), ...realHourly], '24 hourly: the 23 newest fakes plus the real dump');
    assert.deepEqual(d1, [...daily.slice(4), ...realDaily], '7 daily: the 6 newest fakes plus today');
    assert.ok(fs.statSync(path.join(dir, 'hourly', realHourly[0])).size > 100, 'the real dump has content');
    assert.ok(fs.existsSync(path.join(dir, 'hourly', 'notes.txt')), 'files that are not dumps are not touched');
    assert.deepEqual(leftovers(dir), []);

    // A second run on the same UTC day: still 24 hourly, and today's daily dump is not replaced.
    const dailyStat = fs.statSync(path.join(dir, 'daily', realDaily[0]));
    await new Promise((resolve) => setTimeout(resolve, 1200)); // distinct timestamp in the file name
    await backupSh(dir, '--once');
    assert.equal(dumps(dir, 'hourly').length, 24);
    assert.equal(dumps(dir, 'hourly').filter((n) => !hourly.includes(n)).length, 2, 'both real dumps are among the newest');
    assert.deepEqual(dumps(dir, 'daily'), d1);
    assert.equal(fs.statSync(path.join(dir, 'daily', realDaily[0])).mtimeMs, dailyStat.mtimeMs, "today's daily dump was not rewritten");
    assert.deepEqual(leftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--check: healthy only while the newest hourly dump is younger than 2 x the interval', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-check-'));
  try {
    fs.mkdirSync(path.join(dir, 'hourly'));
    await assert.rejects(backupSh(dir, '--check'), 'no dump at all is unhealthy');
    const file = path.join(dir, 'hourly', 'collabdocs-20250101T000000Z.dump');
    fs.writeFileSync(file, 'x');
    await backupSh(dir, '--check'); // fresh file: exit 0
    const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000);
    fs.utimesSync(file, threeHoursAgo, threeHoursAgo);
    await assert.rejects(backupSh(dir, '--check'), 'a 3 h old newest dump is unhealthy at the 1 h interval');
    await backupSh(dir, '--check', { BACKUP_INTERVAL_SECONDS: '7200' }); // under 2 x 2 h
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the real backup service writes a startup dump that restores into a scratch database with the same rows', async () => {
  await up();
  const marker = 'backup-test-' + Date.now();
  for (let i = 0; i < 5; i++) {
    const created = await client.post('/api/docs', { title: marker + '-' + i });
    assert.equal(created.status, 201);
    const saved = await client.put('/api/docs/' + created.body.id, { content: 'content ' + i + ' ü ✓', version: 1 });
    assert.equal(saved.status, 200);
  }
  const before = new Set(dumps(backupDir, 'hourly'));
  // A recreated backup container dumps at start, exactly as on a fresh `up`.
  await compose(['up', '-d', '--force-recreate', '--no-deps', 'backup']);
  let fresh = null;
  const waited = await waitFor(() => {
    fresh = dumps(backupDir, 'hourly').find((n) => !before.has(n));
    return Boolean(fresh);
  }, 60000, 500);
  assert.notEqual(waited, null, 'a new hourly dump appears after the service starts');
  console.log('startup dump appeared after ' + waited + ' ms');
  assert.deepEqual(leftovers(backupDir), [], 'no partial dump is left behind');
  assert.ok(dumps(backupDir, 'daily').length >= 1, 'a daily dump exists');
  assert.equal(fs.statSync(path.join(backupDir, 'hourly', fresh)).uid, Number(env.BACKUP_UID), 'the dump belongs to BACKUP_UID');

  // Nothing writes between the dump and the comparison, so the source still equals the dump.
  const source = await fingerprint('collabdocs');
  await sql('postgres', 'DROP DATABASE IF EXISTS scratch');
  await sql('postgres', 'CREATE DATABASE scratch');
  try {
    await run('docker', ['run', '--rm', '--network', network, '-e', 'PGPASSWORD=' + env.POSTGRES_PASSWORD,
      '-v', backupDir + ':/backups:ro', image, 'pg_restore', '-h', 'db', '-U', dbUser, '--no-owner', '-d', 'scratch', '/backups/hourly/' + fresh]);
    const restored = await fingerprint('scratch');
    assert.equal(restored, source, 'row count and content hash match');
    assert.ok(Number(restored.split(' ')[0]) >= 5);
    const found = await sql('scratch', "SELECT count(*) FROM documents WHERE title LIKE '" + marker + "-%' AND version = 2");
    assert.equal(found, '5', 'the five documents written for this test are in the dump, with their versions');
    assert.ok(Number(await sql('scratch', 'SELECT count(*) FROM schema_migrations')) >= 1, 'schema_migrations is in the dump');
    // Phase 2: the owner of the five documents is in the dump, so a restore keeps ownership.
    assert.equal(
      await sql('scratch', "SELECT count(DISTINCT u.id) FROM documents d JOIN users u ON u.id = d.owner_id WHERE d.title LIKE '" + marker + "-%'"),
      '1',
      'the documents keep their owner after a restore'
    );
    // Phase 2 (P2-S6): the sessions table is in the dump without its rows, so a restore logs everyone out.
    assert.ok(Number(await sql('collabdocs', 'SELECT count(*) FROM sessions WHERE expires_at > now()')) >= 1, 'the source has live sessions');
    assert.equal(await sql('scratch', "SELECT to_regclass('public.sessions') IS NOT NULL"), 't', 'the sessions table exists after a restore');
    assert.equal(await sql('scratch', 'SELECT count(*) FROM sessions'), '0', 'no session row is in the dump');
    assert.ok(Number(await sql('scratch', 'SELECT count(*) FROM users')) >= 1, 'users are in the dump');
  } finally {
    await sql('postgres', 'DROP DATABASE IF EXISTS scratch').catch(() => {});
  }

  // The service healthcheck turns healthy once a fresh dump exists.
  const healthy = await waitFor(async () => (await inspect('backup', '{{.State.Health.Status}}')) === 'healthy', 60000, 1000);
  assert.notEqual(healthy, null, 'Docker reports the backup service healthy');
});

test('failure: with the database stopped, --once exits non-zero and leaves no partial dump; the database comes back', async () => {
  await up();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-fail-'));
  try {
    fs.mkdirSync(path.join(dir, 'hourly'));
    fs.mkdirSync(path.join(dir, 'daily'));
    // A partial dump from an interrupted earlier run must be cleaned up as well.
    fs.writeFileSync(path.join(dir, 'hourly', '.tmp-interrupted.dump'), 'partial');
    await compose(['stop', 'db']);
    await assert.rejects(backupSh(dir, '--once'), 'backup.sh --once fails while the database is down');
    assert.deepEqual(leftovers(dir), [], 'no .tmp- file is left behind');
    assert.deepEqual(dumps(dir, 'hourly'), [], 'no dump was written');
    assert.deepEqual(dumps(dir, 'daily'), []);
  } finally {
    await compose(['start', 'db']).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const back = await waitFor(async () => (await status(baseUrl + '/healthz')) === 200, 60000, 500);
  assert.notEqual(back, null, 'the stack is healthy again after the database starts');
  await up(); // wait until every service, backup included, is healthy again
});
