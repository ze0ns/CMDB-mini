# Образ сервиса резервного копирования (Блок 2 аудита): postgres client + gpg.
# Добавляем gnupg для симметричного шифрования дампов (BACKUP_ENCRYPTION_PASSWORD).
FROM postgres:16-alpine

RUN apk add --no-cache gnupg
