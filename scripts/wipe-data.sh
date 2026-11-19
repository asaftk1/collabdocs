#!/bin/sh
# One-shot data wipe (P2-E13, W1). Runs in the `backup` Compose service (postgres:16-alpine), by hand:
#   docker compose run --rm --no-deps backup sh /scripts/wipe-data.sh --yes
# 1. pg_dump of the whole database to $BACKUP_ROOT/manual/collabdocs-pre-wipe-<UTC time>.dump (session rows
#    excluded, as the hourly backups, P2-S9 V4). The manual/ folder is never pruned by backup.sh.
# 2. The dump is checked with pg_restore --list. Nothing is wiped unless the dump exists and is readable.
# 3. One transaction empties documents (with their grants and revisions, document_access and revisions,
#    Phase 4), sessions and users. Documents must go with their owners (documents.owner_id references users
#    without ON DELETE); the schema and schema_migrations are kept.
# Connection settings come from the standard PG* variables of the backup service.
set -u

ROOT=${BACKUP_ROOT:-/backups}

log() {
  printf '{"ts":"%s","level":"%s","service":"wipe","msg":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2"
}

if [ "${1:-}" != "--yes" ]; then
  log error "refusing to run without --yes: this deletes every user, session and document (after a backup)"
  exit 2
fi

counts() {
  psql -At -v ON_ERROR_STOP=1 -c "SELECT 'users=' || (SELECT count(*) FROM users) || ' sessions=' || (SELECT count(*) FROM sessions) || ' documents=' || (SELECT count(*) FROM documents)"
}

ts=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$ROOT/manual" || { log error "cannot create $ROOT/manual; nothing was wiped"; exit 1; }
tmp="$ROOT/manual/.tmp-pre-wipe-$ts.dump"
final="$ROOT/manual/collabdocs-pre-wipe-$ts.dump"

before=$(counts) || { log error "database not reachable; nothing was wiped"; exit 1; }
log info "before: $before"

if ! pg_dump -Fc --no-owner --exclude-table-data=sessions -f "$tmp"; then
  rm -f "$tmp"
  log error "pg_dump failed; nothing was wiped"
  exit 1
fi
if ! pg_restore --list "$tmp" >/dev/null; then
  rm -f "$tmp"
  log error "the dump is not readable; nothing was wiped"
  exit 1
fi
mv "$tmp" "$final" || { rm -f "$tmp"; log error "cannot rename the dump; nothing was wiped"; exit 1; }
log info "backup written: $final"

if ! psql -v ON_ERROR_STOP=1 -c "BEGIN; TRUNCATE document_access, revisions, documents, sessions, users; COMMIT;" >/dev/null; then
  log error "wipe failed; the data is unchanged (one transaction). Backup: $final"
  exit 1
fi
log info "after: $(counts)"
log info "wiped users, sessions and documents; schema and schema_migrations kept. Restore with pg_restore from $final if needed"
