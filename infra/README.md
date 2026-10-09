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

## Резервное копирование PostgreSQL

Логический дамп (`pg_dump` + gzip), хранение 30 дней, ежедневно в 02:00 UTC.

```bash
# постоянный сервис-планировщик (busybox crond)
docker compose -f docker-compose.yml -f docker-compose.backup.yml up -d backup

# ручной запуск (на хосте без pg_dump — через docker compose exec)
./infra/backup/backup.sh

# восстановление (ВНИМАНИЕ: дамп содержит DROP ... IF EXISTS)
./infra/backup/restore.sh backups/cmdb_cmdb_db_<stamp>.sql.gz

# проверка дампа на отдельной БД, не трогая рабочую
RESTORE_DB=cmdb_restore ./infra/backup/restore.sh backups/<файл>.sql.gz
```

Дампы складываются в `./backups` (исключён из git). Настройки —
`BACKUP_KEEP_DAYS`, `BACKUP_SCHEDULE` (см. `.env.example`).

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
Доменные метрики: `cmdb_ci_total`, `cmdb_ci_status_total{status}`,
`cmdb_critical_alarms`, `cmdb_license_deficit`. HTTP-метрики:
`cmdb_http_requests_total{method,path,status}` и
`cmdb_http_request_duration_seconds`.

Дашборд и источник данных подключаются автоматически:
`infra/monitoring/grafana/provisioning/`.

## CI/CD

- `.github/workflows/ci.yml` — pytest (PostgreSQL-сервис), сборка фронтенда,
  сборка Docker-образов.
- `.github/workflows/release.yml` — публикация образов в GHCR по тегу `v*`;
  шаг деплоя — точка расширения под ваш стенд (Ansible/SSH/K8s/compose).
- `.gitlab-ci.yml` — эквивалентный конвейер для GitLab CI (опционально).

## Переменные окружения

Полный список с пояснениями — в `.env.example`.
