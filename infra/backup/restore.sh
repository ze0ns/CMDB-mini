#!/usr/bin/env bash
# Восстановление CMDB из дампа, созданного backups/backup.sh (Этап 8).
#
# ВНИМАНИЕ: дамп содержит DROP-инструкции (--clean --if-exists), поэтому таблицы
# целевой БД будут пересозданы. Использовать осознанно (аварийное восстановление).
#
# Использование:
#   ./infra/backup/restore.sh backups/cmdb_cmdb_db_20260101T020000Z.sql.gz
#
# Для проверки дампа на отдельной БД:
#   RESTORE_DB=cmdb_restore ./infra/backup/restore.sh <файл>
#
# Режим: RESTORE_MODE=auto|direct|docker (auto: контейнер -> psql, хост -> docker exec)
set -euo pipefail

FILE="${1:?использование: restore.sh <backup.sql.gz>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB_NAME="${RESTORE_DB:-${PGDATABASE:-cmdb_db}}"
DB_USER="${PGUSER:-cmdb_user}"
MODE="${RESTORE_MODE:-auto}"
if [[ "$MODE" == "auto" ]]; then
  if [[ "${BACKUP_IN_CONTAINER:-0}" == "1" ]]; then MODE="direct"; else MODE="docker"; fi
fi

[[ -f "$FILE" ]] || { echo "Файл не найден: $FILE" >&2; exit 1; }

if [[ "$MODE" == "direct" ]]; then
  gunzip -c "$FILE" | PGPASSWORD="${PGPASSWORD:-cmdb_pass}" psql \
    -h "${PGHOST:-db}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME"
else
  gunzip -c "$FILE" | docker compose -f "$ROOT/docker-compose.yml" exec -T "${DB_SERVICE:-db}" \
    psql -U "$DB_USER" -d "$DB_NAME"
fi

echo "Восстановление завершено: $DB_NAME <- $FILE"
