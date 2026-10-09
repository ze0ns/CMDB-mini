#!/usr/bin/env bash
# Восстановление CMDB из дампа, созданного backups/backup.sh (Этап 8).
#
# ВНИМАНИЕ: дамп содержит DROP-инструкции (--clean --if-exists), поэтому таблицы
# целевой БД будут пересозданы. Использовать осознанно (аварийное восстановление).
#
# Использование:
#   ./infra/backup/restore.sh backups/cmdb_cmdb_db_20260101T020000Z.sql.gz
#   BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/restore.sh <файл>.sql.gz.gpg
#
# Для проверки дампа на отдельной БД:
#   RESTORE_DB=cmdb_restore ./infra/backup/restore.sh <файл>
#
# Режим: RESTORE_MODE=auto|direct|docker (auto: контейнер -> psql, хост -> docker exec)
set -euo pipefail

FILE="${1:?использование: restore.sh <backup.sql.gz[.gpg]>}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DB_NAME="${RESTORE_DB:-${PGDATABASE:-cmdb_db}}"
DB_USER="${PGUSER:-cmdb_user}"
ENC_PASSWORD="${BACKUP_ENCRYPTION_PASSWORD:-}"
MODE="${RESTORE_MODE:-auto}"
if [[ "$MODE" == "auto" ]]; then
  if [[ "${BACKUP_IN_CONTAINER:-0}" == "1" ]]; then MODE="direct"; else MODE="docker"; fi
fi

[[ -f "$FILE" ]] || { echo "Файл не найден: $FILE" >&2; exit 1; }

# Читаем дамп в stdout (расшифровываем, если .gpg)
feed() {
  if [[ "$FILE" == *.gpg ]]; then
    [[ -n "$ENC_PASSWORD" ]] || {
      echo "Для .gpg-дампа задайте BACKUP_ENCRYPTION_PASSWORD" >&2
      exit 1
    }
    command -v gpg >/dev/null 2>&1 || { echo "gpg не установлен" >&2; exit 1; }
    gpg --batch --yes --decrypt --passphrase-fd 3 3<<<"$ENC_PASSWORD" "$FILE"
  else
    cat "$FILE"
  fi
}

if [[ "$MODE" == "direct" ]]; then
  feed | gunzip -c | PGPASSWORD="${PGPASSWORD:-cmdb_pass}" psql \
    -h "${PGHOST:-db}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME"
else
  feed | gunzip -c | docker compose -f "$ROOT/docker-compose.yml" exec -T "${DB_SERVICE:-db}" \
    psql -U "$DB_USER" -d "$DB_NAME"
fi

echo "Восстановление завершено: $DB_NAME <- $FILE"
