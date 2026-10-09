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
#   BACKUP_ENCRYPTION_PASSWORD  пароль симметричного шифрования (gpg AES256);
#                    если задан — дамп получает суффикс .gpg (Блок 2 аудита)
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
ENC_PASSWORD="${BACKUP_ENCRYPTION_PASSWORD:-}"
MODE="${BACKUP_MODE:-auto}"
if [[ "$MODE" == "auto" ]]; then
  if [[ "${BACKUP_IN_CONTAINER:-0}" == "1" ]]; then MODE="direct"; else MODE="docker"; fi
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SUFFIX=".sql.gz"
[[ -n "$ENC_PASSWORD" ]] && SUFFIX=".sql.gz.gpg"
OUT="$BACKUP_DIR/cmdb_${DB_NAME}_${STAMP}${SUFFIX}"
TMP="${OUT}.part"

# Атомарность: пишем во временный файл, по успеху переименовываем
trap 'rm -f "$TMP"' EXIT

dump_pg() {
  if [[ "$MODE" == "direct" ]]; then
    PGPASSWORD="${PGPASSWORD:-cmdb_pass}" pg_dump \
      -h "${PGHOST:-db}" -p "${PGPORT:-5432}" -U "$DB_USER" -d "$DB_NAME" \
      --no-owner --no-privileges --clean --if-exists
  else
    docker compose -f "$ROOT/docker-compose.yml" exec -T "$DB_SERVICE" \
      pg_dump -U "$DB_USER" -d "$DB_NAME" \
      --no-owner --no-privileges --clean --if-exists
  fi
}

if [[ -n "$ENC_PASSWORD" ]]; then
  # Блок 2 аудита: бэкап не должен храниться открытым текстом
  command -v gpg >/dev/null 2>&1 || {
    echo "backup: задан BACKUP_ENCRYPTION_PASSWORD, но gpg не установлен" >&2
    exit 1
  }
  dump_pg | gzip -9 | gpg --batch --yes --symmetric --cipher-algo AES256 \
    --passphrase-fd 3 3<<<"$ENC_PASSWORD" > "$TMP"
else
  dump_pg | gzip -9 > "$TMP"
fi

mv "$TMP" "$OUT"
trap - EXIT
echo "backup: $OUT ($(du -h "$OUT" | cut -f1))"

# Ротация: удаляем дампы старше KEEP_DAYS (в т.ч. зашифрованные)
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'cmdb_*.sql.gz' -o -name 'cmdb_*.sql.gz.gpg' \) \
  -mtime "+${KEEP_DAYS}" -print -delete
