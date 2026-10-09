# CMDB Portal

Веб-портал управления конфигурационными единицами (CMDB) для ИТ-отдела:
учёт КЕ, связей и топологии, ПО и лицензий, интеграции с Zabbix и Active
Directory, ролевой доступ, аудит. Реализован по ТЗ `TZ_CMDB_Portal.docx`.

## Стек

- **Backend:** FastAPI + SQLAlchemy 2 + Alembic, PostgreSQL 16, APScheduler,
  `pyzabbix`, `ldap3`, `prometheus-client`.
- **Frontend:** React 18 + Ant Design 5 + Vite, `@xyflow/react` + `@dagrejs/dagre`
  (топология).
- **Инфраструктура:** Docker Compose, nginx (TLS-терминатор), внутренний УЦ,
  Prometheus + Grafana, ежедневные бэкапы PostgreSQL.

## Быстрый старт (dev)

```bash
cp .env.example .env              # заполнить AUTH_SECRET, DATA_ENCRYPTION_KEY, пароли
./infra/gen_cert.sh               # сертификат портала (внутренний УЦ)
docker compose up -d --build
docker compose run --rm backend alembic upgrade head   # создаёт схему и роль cmdb_app
docker compose run --rm backend python -m app.seed
```

- Портал: https://localhost (самоподписанный УЦ — `curl -k` или довериться `ca.crt`)
- API: http://localhost:8010 , документация: `/docs`
- Health: http://localhost:8010/healthz , метрики: `/metrics` (внутренняя сеть)

Dev-пользователи: `admin` / `engineer` / `helpdesk`, пароль `cmdb-dev-pass`.

Приложение работает под least-privilege ролью `cmdb_app` (создаётся миграцией),
миграции — под владельцем (`MIGRATION_DATABASE_URL`). Аудит append-only,
`license_key` шифруется при заданном `DATA_ENCRYPTION_KEY`. См.
[`infra/README.md`](infra/README.md).

## Тесты

```bash
# изолированная БД cmdb_test, рабочая cmdb_db не затрагивается
docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests
```

## Эксплуатация (Этап 8)

```bash
# мониторинг: Prometheus :9090, Grafana :3001
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d

# ежедневные бэкапы (02:00 UTC, хранение 30 дней, опц. gpg-шифрование) -> ./backups
docker compose -f docker-compose.yml -f docker-compose.backup.yml up -d backup

# ручной бэкап / восстановление
./infra/backup/backup.sh
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/backup.sh   # зашифрованный дамп (.gpg)
./infra/backup/restore.sh backups/<файл>.sql.gz[.gpg]
```

CI/CD: GitHub Actions (`.github/workflows/`) — тесты, сборка фронтенда, сборка
образов, публикация в GHCR по тегам. Альтернатива для GitLab — `.gitlab-ci.yml`.

Подробности по инфраструктуре — в [`infra/README.md`](infra/README.md).

## Структура

```
src/backend      FastAPI-приложение, миграции Alembic, тесты (pytest)
src/frontend     SPA (React + Ant Design), сборка Vite
infra/           nginx, внутренний УЦ, скрипты бэкапа, конфиги мониторинга
docker-compose*.yml  основной стек, тесты, бэкап, мониторинг
HANDOFF.md       журнал разработки по этапам
```
