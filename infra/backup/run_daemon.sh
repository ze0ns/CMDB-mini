#!/bin/sh
# Демон планировщика бэкапов внутри контейнера сервиса backup (Этап 8).
# Использует busybox crond из образа postgres:16-alpine.
set -eu

: "${BACKUP_SCHEDULE:=0 2 * * *}"   # ежедневно в 02:00 (UTC)
: "${BACKUP_DIR:=/backups}"

mkdir -p "$BACKUP_DIR"
echo "Планировщик бэкапов: расписание '${BACKUP_SCHEDULE}', каталог ${BACKUP_DIR}"

echo "${BACKUP_SCHEDULE} /opt/backup/backup.sh >> ${BACKUP_DIR}/backup.log 2>&1" > /etc/crontabs/root

# crond в busybox: -f (foreground), -l 8 (уровень логов)
exec crond -f -l 8
