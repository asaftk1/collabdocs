#!/bin/sh
# Hourly pg_dump with tiered retention. Runs in the `backup` Compose service (postgres:16-alpine).
#   (no argument)  dump now, then every BACKUP_INTERVAL_SECONDS
#   --once         one dump and prune, then exit (non-zero if the dump failed)
#   --check        exit 0 if the newest hourly dump is younger than 2 x the interval (used by the healthcheck)
# Connection settings come from the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
# Phase 2 (P2-S6): the data of the sessions table is not dumped (its definition is). A restore logs
# everyone out, and a stolen dump holds no session that is still alive.
set -u

ROOT=${BACKUP_ROOT:-/backups}
INTERVAL=${BACKUP_INTERVAL_SECONDS:-3600}
KEEP_HOURLY=24
KEEP_DAILY=7

log() {
  printf '{"ts":"%s","level":"%s","service":"backup","msg":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2"
}

# Keep the newest $2 files named collabdocs-*.dump in $ROOT/$1; names sort by time.
prune() {
  ls -1 "$ROOT/$1" | grep '^collabdocs-.*\.dump$' | sort -r | tail -n +$(($2 + 1)) |
    while read -r name; do
      rm -f "$ROOT/$1/$name"
    done
}

dump_once() {
  mkdir -p "$ROOT/hourly" "$ROOT/daily" || { log error "cannot create backup directories"; return 1; }
  # A partial dump from an interrupted run never looks valid: it only ever has a .tmp- name.
  rm -f "$ROOT"/hourly/.tmp-* "$ROOT"/daily/.tmp-*

  ts=$(date -u +%Y%m%dT%H%M%SZ)
  day=$(date -u +%Y-%m-%d)
  tmp="$ROOT/hourly/.tmp-$ts.dump"
  final="$ROOT/hourly/collabdocs-$ts.dump"

  if ! pg_dump -Fc --no-owner --exclude-table-data=sessions -f "$tmp"; then
    rm -f "$tmp"
    log error "pg_dump failed"
    return 1
  fi
  mv "$tmp" "$final" || { rm -f "$tmp"; log error "cannot rename dump"; return 1; }

  # The first dump of each UTC day is also kept as the daily dump.
  daily="$ROOT/daily/collabdocs-$day.dump"
  if [ ! -e "$daily" ]; then
    if cp "$final" "$ROOT/daily/.tmp-$day.dump" && mv "$ROOT/daily/.tmp-$day.dump" "$daily"; then
      :
    else
      rm -f "$ROOT/daily/.tmp-$day.dump"
      log error "cannot write daily dump"
    fi
  fi

  prune hourly "$KEEP_HOURLY"
  prune daily "$KEEP_DAILY"
  log info "dump written collabdocs-$ts.dump"
}

check() {
  newest=$(ls -1 "$ROOT/hourly" 2>/dev/null | grep '^collabdocs-.*\.dump$' | sort | tail -n 1)
  [ -n "$newest" ] || exit 1
  [ -n "$(find "$ROOT/hourly/$newest" -mmin "-$((INTERVAL * 2 / 60))")" ]
}

case "${1:-}" in
  --once)
    dump_once
    exit $?
    ;;
  --check)
    check
    exit $?
    ;;
  *)
    trap 'exit 0' TERM INT
    log info "backup service started, interval ${INTERVAL}s"
    while :; do
      dump_once || true
      sleep "$INTERVAL" &
      wait $!
    done
    ;;
esac
