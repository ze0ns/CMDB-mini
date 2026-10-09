#!/usr/bin/env bash
# Ежедневный бэкап PostgreSQL с ротацией (Этап 8, ТЗ — резервное копирование).
#
# Делает логический дамп (pg_dump, формат plain + gzip), сохраняет в BACKUP_DIR
# и удаляет копии старше BACKUP_KEEP_DAYS дней (по умолчанию 30).
#
# Скрипт работает в двух режимах:
#   1) внутри контейнера с клиентом pg_dump (сервис backup) — используется pg_dump;
#   2) на хосте без pg_dump — через `docker compose exec db pg_dump`.
#
# Переменные окружения:
#   BACKUP_DIR       каталог бэкапов        (по умолчанию <repo>/backups)
#   BACKUP_KEEP_DAYS срок хранения, дней    (по умолчанию 30)
#   BACKUP_MODE      auto|direct|docker     (по умолчанию auto)
#   PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD — параметры подключения
#
# Режим auto: внутри контейнера backup (BACKUP_IN_CONTAINER=1) — прямой pg_dump;
# на хосте — `docker compose exec db pg_dump`. Если у хоста есть сетевой доступ
# к БД напрямую, задайте BACKUP_MODE=direct.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-30}"
DB_NAME="${PGDATABASE:-cmdb_db}"
DB_USER="${PGUSER:-cmdb_user}"
DB_SERVICE="${DB_SERVICE:-db}"
MODE="${BACKUP_MODE:-auto}"
if [[ "$MODE" == "auto" ]]; then
  if [[ "${BACKUP_IN_CONTAINER:-0}" == "1" ]]; then MODE="direct"; else MODE="docker"; fi
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/cmdb_${DB_NAME}_${STAMP}.sql.gz"
TMP="${OUT}.part"

# Атомарность: пишем во временный файл, по успеху переименовываем
trap 'rm -f "$TMP"' EXIT

if [[ "$MODE" == "direct" ]]; then
  PGPASSWORD="${PGPASSWORD:-cmdb_pass}" pg_dump \
    -h "${PGHOST:-db}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME" \
    --no-owner --no-privileges --clean --if-exists \
    | gzip -9 > "$TMP"
else
  docker compose -f "$ROOT/docker-compose.yml" exec -T "$DB_SERVICE" \
    pg_dump -U "$DB_USER" -d "$DB_NAME" \
    --no-owner --no-privileges --clean --if-exists \
    | gzip -9 > "$TMP"
fi

mv "$TMP" "$OUT"
trap - EXIT
echo "backup: $OUT ($(du -h "$OUT" | cut -f1))"

# Ротация: удаляем дампы старше KEEP_DAYS
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'cmdb_*.sql.gz' -mtime "+${KEEP_DAYS}" -print -delete
