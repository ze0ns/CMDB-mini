# Инфраструктура CMDB Portal

Материалы эксплуатации, добавленные на Этапе 8 (CI/CD, TLS, бэкапы, мониторинг).

## TLS: внутренний удостоверяющий центр (УЦ)

Вместо самоподписанного сертификата используется внутренний корневой УЦ.

```bash
./infra/ca/gen_ca.sh       # создать корневой УЦ (один раз): infra/certs/ca.{crt,key}
./infra/gen_cert.sh        # выпустить серверный сертификат cmdb.{crt,key}
FORCE=1 ./infra/gen_cert.sh   # перевыпустить серверный сертификат
```

- `infra/certs/` исключён из git. `ca.key` храните строго конфиденциально
  (идеально — вынести на офлайн-носитель/HSM).
- SAN и CN настраиваются через `SERVER_NAMES`, `CERT_CN` (см. `.env.example`).
- Публичный `ca.crt` отдаётся nginx по `https://<host>/ca.crt` — установите его
  в доверенные на клиентских машинах, чтобы убрать предупреждения браузера.
- Проверка цепочки: `openssl verify -CAfile infra/certs/ca.crt infra/certs/cmdb.crt`.

## Роли БД и шифрование чувствительных колонок

Блок 2 аудита:

- Приложение (`backend`) работает под **least-privilege ролью** `cmdb_app`
  (`DATABASE_URL`). Миграции и DCL выполняются владельцем БД под
  `MIGRATION_DATABASE_URL` (роль `cmdb_user`).
- У роли приложения на `audit_log` оставлены только `SELECT`/`INSERT`
  (`UPDATE`/`DELETE`/`TRUNCATE` отозваны) плюс триггер
  `trg_audit_log_immutable` — журнал аудита append-only (ТЗ 4.7).
- Роль создаётся миграцией при заданном `CMDB_APP_DB_PASSWORD`
  (`CMDB_APP_DB_USER`, по умолчанию `cmdb_app`). Проверка:

```bash
docker compose exec -T db psql -U cmdb_user -d cmdb_db \
  -c "SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name='audit_log' AND grantee='cmdb_app';"
# psql -U cmdb_app -c "DELETE FROM audit_log;"  → ERROR permission denied
```

- Чувствительные колонки (например, `license.license_key`) шифруются
  `pgcrypto` при заданном `DATA_ENCRYPTION_KEY` (в проде обязателен, ≥32 байт).
  Без ключа (dev) колонка хранится открыто. Ключ лицензии виден только админу;
  остальным отдаётся как `***`.

## Резервное копирование PostgreSQL

Логический дамп (`pg_dump` + gzip), хранение 30 дней, ежедневно в 02:00 UTC.
При заданном `BACKUP_ENCRYPTION_PASSWORD` дамп дополнительно шифруется
(gpg, AES256) и получает суффикс `.sql.gz.gpg`. Сервис `backup` собирается из
`infra/backup/Dockerfile` (postgres client + gnupg).

```bash
# постоянный сервис-планировщик (busybox crond)
docker compose -f docker-compose.yml -f docker-compose.backup.yml up -d backup

# ручной запуск (на хосте без pg_dump — через docker compose exec)
./infra/backup/backup.sh

# зашифрованный бэкап (пароль обязателен и при восстановлении)
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/backup.sh

# восстановление (ВНИМАНИЕ: дамп содержит DROP ... IF EXISTS)
./infra/backup/restore.sh backups/cmdb_cmdb_db_<stamp>.sql.gz
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/restore.sh backups/<stamp>.sql.gz.gpg

# проверка дампа на отдельной БД, не трогая рабочую
RESTORE_DB=cmdb_restore ./infra/backup/restore.sh backups/<файл>.sql.gz
```

Дампы складываются в `./backups` (исключён из git). Настройки —
`BACKUP_KEEP_DAYS`, `BACKUP_SCHEDULE`, `BACKUP_ENCRYPTION_PASSWORD`
(см. `.env.example`). **Off-host:** смонтируйте `./backups` на внешний носитель
или добавьте шаг выгрузки (rsync/rclone в S3/NFS) в конец `backup.sh` либо
отдельным таймером — репозиторий намеренно не хардкодит хранилище.

## Мониторинг (Prometheus + Grafana)

```bash
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d
```

| Сервис            | Адрес                    | Назначение                          |
|-------------------|--------------------------|-------------------------------------|
| Prometheus        | http://localhost:9090    | сбор метрик (15s), хранение 30 дней |
| Grafana           | http://localhost:3001    | дашборд «CMDB Portal» (admin / пароль из `GRAFANA_PASSWORD`) |
| postgres_exporter | внутренний `:9187`       | метрики PostgreSQL                  |

Метрики backend отдаются на `/metrics` (прометеевский формат) и наружу не
публикуются — Prometheus обращается к `backend:8000` внутри compose-сети.
У TLS-шлюза `/metrics` дополнительно ограничен приватными сетями
(`allow 10/8, 172.16/12, 192.168/16; deny all`).
Доменные метрики: `cmdb_ci_total`, `cmdb_ci_status_total{status}`,
`cmdb_critical_alarms`, `cmdb_license_deficit`,
`cmdb_login_limiter_keys{kind="failures"|"locked"}`. HTTP-метрики:
`cmdb_http_requests_total{method,path,status}` и
`cmdb_http_request_duration_seconds`.

Метки HTTP-метрик ограничены белым списком (находка C-3): `path` — только
шаблон маршрута (`/api/ci/{ci_id}`), для несовпавших путей — `/api/*` (по
известному префиксу) или `<unmatched>`; `method` — стандартные HTTP-методы,
иначе `OTHER`. Поэтому перебор путей/методов не создаёт новых серий: число
серий не зависит от действий клиента (проверено `tests/test_metrics_cardinality.py`).

## Логи контейнеров

Ротация задана для всех сервисов: `max-size=${LOG_MAX_SIZE:-10m}`,
`max-file=${LOG_MAX_FILES:-3}` (до 30 МБ на контейнер). Это не косметика:
nginx/uvicorn пишут в лог URI запроса, а URI задаёт клиент — без ограничения
перебор путей заполняет `/var` (там же лежат данные PostgreSQL).

- проверить: `docker inspect cmdb-nginx-1 --format '{{.HostConfig.LogConfig}}'`;
- изменить: `LOG_MAX_SIZE`/`LOG_MAX_FILES` в `.env`, затем
  `docker compose up -d` (потребуется пересоздание контейнеров);
- диагностика по логам: `docker compose logs --since 10m backend`.

Дашборд и источник данных подключаются автоматически:
`infra/monitoring/grafana/provisioning/`.

## Hardening контейнеров и nginx (Блок 4 аудита)

- **Non-root backend**: образ собирается с `USER app` (`uid=999`); приложение
  ничего не пишет на диск. Тестовый образ (`target: test`) возвращает root —
  там `pytest` пишет кэши в `/app`.
- **Healthcheck'и и лимиты**: backend (GET `/healthz`), nginx (https
  `/healthz` с `--no-check-certificate`), frontend и db (`pg_isready`);
  `restart: unless-stopped`, `mem_limit`/`cpus`. Статус: `docker compose ps`.
- **nginx-заголовки** (и у шлюза, и у frontend-сервера): `server_tokens off`,
  HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Permissions-Policy`,
  `Content-Security-Policy` (для SPA: `script-src 'self'`,
  `style-src 'self' 'unsafe-inline'` — AntD использует inline-стили).
- **Таймауты докруток**: `client_max_body_size 10m` (импорт CSV до 5 МБ),
  `proxy_read_timeout 900s` для `/api/admin/import` и строки синхронизаций
  `/api/admin/integrations/*`.
- **Спеки/метрики**: `/docs`, `/openapi.json`, `/metrics` открыты по решению
  (портал внутренний, весь `/api` закрыт JWT); у шлюза `/metrics` — только с
  приватных сетей.
- **Креды**: в compose только через `${VAR:-default}` — единый источник —
  `.env`/`.env.example` (включая роли БД `POSTGRES_*`, `CMDB_APP_DB_*`).
- **Ротация логов контейнеров** (находка C-3b): у всех сервисов (базовый стек,
  monitoring, backup, tests) задан драйвер `json-file` с
  `max-size=${LOG_MAX_SIZE:-10m}` и `max-file=${LOG_MAX_FILES:-3}` — до 30 МБ на
  контейнер. Без лимита логи растут бесконечно, а их содержимое частично задаёт
  клиент: nginx пишет в access-log URI запроса (в контейнере `access.log` —
  симлинк на `/dev/stdout`), поэтому перебор путей забивает `/var` — на этом
  хосте он доходил до 100%, PostgreSQL уходил в recovery-цикл. Проверка:
  `docker inspect cmdb-nginx-1 --format '{{.HostConfig.LogConfig}}'`.
  Ротация подтверждена вживую: после ~19 МБ, записанных в stdout PID 1, файлы
  выглядят как `-json.log` + `-json.log.1` + `-json.log.2` (10 МБ каждый).

## CI/CD

- `.github/workflows/ci.yml` — pytest (PostgreSQL-сервис) + `pip-audit`,
  сборка фронтенда + `npm audit --omit=dev`, сборка Docker-образов.
- `.github/workflows/release.yml` — публикация образов в GHCR по тегу `v*`;
  шаг деплоя — точка расширения под ваш стенд (Ansible/SSH/K8s/compose).
- `.gitlab-ci.yml` — эквивалентный конвейер для GitLab CI (опционально).

## Переменные окружения

Полный список с пояснениями — в `.env.example`.
