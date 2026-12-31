#!/bin/sh
set -e

DATA_DIR="${DATA_DIR:-/app/data}"
DB_PATH="${INVOICES_DB:-${DATA_DIR}/invoices.db}"
LOG_PATH="${LOG_PATH:-${DATA_DIR}/log.md}"

mkdir -p "$(dirname "$DB_PATH")" "$(dirname "$LOG_PATH")"

if [ ! -f "$DB_PATH" ] && [ -f /app/seed/invoices.db ]; then
  tmp_db="${DB_PATH}.tmp.$$"
  cp /app/seed/invoices.db "$tmp_db"
  mv -n "$tmp_db" "$DB_PATH" 2>/dev/null || rm -f "$tmp_db"
fi

if [ ! -f "$LOG_PATH" ]; then
  touch "$LOG_PATH"
fi

exec "$@"
