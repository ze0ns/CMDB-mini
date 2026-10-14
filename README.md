# CMDB Portal

Веб-портал управления конфигурационными единицами (CMDB) для ИТ-отдела:
учёт КЕ, связей и топологии, каталог ПО и лицензий, интеграции с Zabbix и
Active Directory, ролевой доступ и append-only аудит. Реализован по ТЗ
`TZ_CMDB_Portal.docx`.

**Статус:** все 8 этапов разработки и 5 блоков аудита завершены —
**128 автотестов, покрытие 88%, CI с `pip-audit`/`npm audit`**, стек healthy
см. [HANDOFF.md](HANDOFF.md).

## Возможности

- **Реестр КЕ** — типы, атрибуты (конструктор), жизненный цикл
  (`purchased → deployment → in_service → repair → archive`), поиск по имени и
  атрибутам (< 0.5 с на 5000 КЕ).
- **Топология** — граф «Бизнес-сервис → ПО → Сервер → Сетевое устройство»
  (React Flow + dagre, отрисовка < 1.5 с на x5).
- **ПО и лицензии** — типы personal/pool/subscription, сроки
  (напоминание за 30 дней до истечения), утилизация, назначение на КЕ.
- **ИТ-Активы** — контейнеры ITAM: актив объединяет несколько КЕ и позиций ПО
  (m2m), собственные поля: инвентарный номер, категория, владелец, статус
  жизненного цикла (planned/in_use/retired), дата покупки и стоимость.
- **Дашборд** — сводка по ИТ-активам (всего, по категориям и статусам жизненного
  цикла), проблемы с лицензиями и критичные алармы Zabbix (High/Disaster).
- **Интеграции** — Zabbix (хосты, аварии) и AD (синхронизация ПК, архивация
  неактивных), настраиваемые расписания, ручной запуск, журнал синхронизаций.
  Сопоставление «узел сети → ИТ-Актив» по маске имени: при синхронизации узлы
  автоматически включаются в актив, карточка актива показывает данные узла
  и его критичные аварии (High/Disaster).
- **CSV-импорт** КЕ и ПО (до 5 МБ) с валидацией атрибутов.
- **Роли** — `admin` / `engineer` / `viewer` (см. раздел «Пользователи и роли»).
- **Аудит** — журнал изменений append-only (триггер запрещает UPDATE/DELETE),
  секреты не логируются и не возвращаются не-админам.

## Стек

| Слой | Технологии |
|---|---|
| Backend | FastAPI, SQLAlchemy 2 + Alembic, PostgreSQL 16, APScheduler, `pyzabbix`, `ldap3`, `prometheus-client`, PyJWT, `pgcrypto` |
| Frontend | React 18 + Ant Design 5 + Vite, `@xyflow/react` + `@dagrejs/dagre` |
| Инфраструктура | Docker Compose, nginx (TLS-терминатор), внутренний УЦ, Prometheus + Grafana + postgres_exporter, шифрованные бэкапы |

---

## Быстрый старт (dev)

Требуется Docker с плагином compose.

```bash
cp .env.example .env               # заполнить AUTH_SECRET, DATA_ENCRYPTION_KEY
./infra/gen_cert.sh                # сертификат портала (внутренний УЦ, разово)
docker compose up -d --build       # поднять backend, db, nginx, frontend
docker compose run --rm backend alembic upgrade head   # схема + роль cmdb_app
docker compose run --rm backend python -m app.seed     # сид пользователей/типов (разово)
docker compose ps                  # всё должно быть healthy
```

Портал: **https://localhost** (доверьтесь `ca.crt` с `/ca.crt`, либо `curl -k`).

Dev-пользователи: `admin` / `engineer` / `helpdesk`, пароль `cmdb-dev-pass`
(подставляется, если `SEED_USER_PASSWORD` пуст).

В продакшене dev-пароль не работает: сид принимает только явный
`SEED_USER_PASSWORD` (≥ 12 символов, не заглушка), а без него создаёт учётки
**без** локального пароля — вход только через AD/LDAP. Если в БД уже остался
локальный пароль `cmdb-dev-pass`, приложение в продакшене не стартует и
печатает SQL для отключения такого входа.

## Доступы и порты

| Назначение | Адрес | Примечание |
|---|---|---|
| Портал (HTTPS) | `https://localhost` | TLS-шлюз nginx (`80→443`), основной путь |
| Backend API / Swagger | `http://127.0.0.1:8010` | только loopback (dev-доступ, `/docs`, `/metrics`) |
| Frontend (dev) | `http://localhost:3000` | dev-обход шлюза без TLS |
| Prometheus | `http://localhost:9090` | метрики (внутренняя сеть) |
| Grafana | `http://localhost:3001` | `admin` / `${GRAFANA_PASSWORD:-admin}` |
| Health | `/healthz` | `{"status":"ok","db":"ok"}` |

> ⚠️ Порт `8010` публикуется **только на loopback** (`127.0.0.1:8010`) — из сети
> backend недоступен, вход и метрики идут через шлюз nginx. Порты `3000`, `9090`,
> `3001` открыты наружу **только для dev**: для прод-развёртывания их нужно
> закрыть/ограничить — см. [POST_AUDIT_IMPROVEMENT_PLAN.md](POST_AUDIT_IMPROVEMENT_PLAN.md), Этап A.

## Пользователи и роли

| Роль | Права |
|---|---|
| `admin` | всё: пользователи, типы/атрибуты, настройки интеграций, импорт, ручные sync, удаление |
| `engineer` | запись: КЕ, связи, ПО, лицензии, назначения |
| `viewer` (helpdesk) | только чтение: дашборд, реестр, карточки, лицензии, аудит |

Локальные пароли хешируются (pbkdf2-sha256, 390k итераций). Аутентификация —
JWT (HS256, TTL 12 ч) + опционально LDAP/AD (TLS-проверка цепочки).

## Конфигурация

Все переменные описаны в `.env.example`. Ключевые:

| Переменная | Назначение | Прод |
|---|---|---|
| `APP_ENV` | `development` / `production` | обязателен |
| `AUTH_SECRET` | подпись JWT, ≥ 32 байт | обязателен |
| `DATA_ENCRYPTION_KEY` | шифрование `license_key` (pgcrypto), ≥ 32 байт | обязателен |
| `CMDB_APP_DB_USER/PASSWORD` | least-privilege роль приложения | обязательны |
| `POSTGRES_USER/PASSWORD/DB` | владелец БД (миграции) | обязательны |
| `MIGRATION_DATABASE_URL` | URL для миграций/DCL | автоматически из ролей |
| `DB_POOL_SIZE/MAX_OVERFLOW/RECYCLE` | пул соединений (Block 3) | по умолчанию 5/10/1800 |
| `SEED_USER_PASSWORD` | локальный пароль сид-учёток | ≥ 12 символов, не заглушка; пусто = вход через AD/LDAP |
| `BACKUP_ENCRYPTION_PASSWORD` | gpg-шифрование бэкапов (AES256) | рекомендуется |
| `LOGIN_MAX_ATTEMPTS/WINDOW/LOCKOUT` | защита входа от перебора | по умолчанию 10/300/300 |
| `LOGIN_LIMITER_MAX_KEYS` | потолок числа ключей лимитера входа (защита памяти) | по умолчанию 10000 |
| `TRUSTED_PROXIES` | CIDR, которым доверяем `X-Forwarded-For`/`X-Real-IP` | сузить до адреса шлюза |
| `LOG_MAX_SIZE`/`LOG_MAX_FILES` | ротация логов контейнеров (json-file) | по умолчанию `10m` / `3` |

В `production` приложение откажется стартовать без валидных секретов
(`validate_security_config`).

## Команды

```bash
docker compose up -d                 # поднять стек
docker compose ps                    # статус + health
docker compose logs -f backend       # логи сервиса
docker compose restart backend       # перезапуск после правки backend-кода
docker compose up -d --build         # пересборка после правки Dockerfile/конфигов
docker compose down                  # остановить (volume pgdata сохраняется)
```

### Тесты

```bash
# весь набор в изолированной БД cmdb_test (рабочая cmdb_db не затрагивается)
docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests pytest -q

# отдельный файл / тест
docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests pytest tests/test_security_block5.py -q

# покрытие
docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests pytest --cov=app --cov-report=term
```

### UI smoke (терминальный, без браузера)

Сборка SPA разбита на чанки (`React.lazy` + динамические `import()`), поэтому
smoke прогоняет граф ES-модулей через `vm.SourceTextModule` в контексте
jsdom-окна — для этого нужен флаг `--experimental-vm-modules` (и установленный
`jsdom` v29+). Также рекомендуется поднять статику локально
(`npx vite build && npx vite preview --port 3011`) и указать `UI_BASE`.

```bash
cd src/frontend
npm i --no-save jsdom
npm run smoke                            # сценарий администратора
UI_VIEWER=1 npm run smoke                # сценарий read-only (helpdesk)
# против локального preview вместо docker-frontend:
UI_BASE=http://localhost:3011 npm run smoke
```

### Миграции

```bash
docker compose run --rm backend alembic upgrade head
docker compose run --rm backend alembic current
```

### Бэкапы

```bash
# расписание (ежедневно 02:00 UTC, хранение 30 дней) -> ./backups
docker compose -f docker-compose.yml -f docker-compose.backup.yml up -d backup

# ручной дамп (обычный / зашифрованный)
./infra/backup/backup.sh
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/backup.sh

# восстановление в рабочую БД (дамп содержит DROP ... IF EXISTS!)
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/restore.sh backups/<файл>.sql.gz.gpg

# проверка на отдельной БД, не трогая рабочую
RESTORE_DB=cmdb_restore ./infra/backup/restore.sh backups/<файл>.sql.gz
```

### Мониторинг

```bash
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d
```

Метрики backend: `cmdb_ci_total`, `cmdb_ci_status_total`, `cmdb_critical_alarms`,
`cmdb_license_deficit`, `cmdb_login_limiter_keys`, HTTP-счётчики и гистограммы.
Дашборд Grafana подключается автоматически (provisioning).

Метки HTTP-метрик ограничены белым списком (шаблон маршрута или `<unmatched>`,
метод → `OTHER`), поэтому перебор путей не растит число серий.

### Логи контейнеров

У всех сервисов задана ротация `json-file` (`LOG_MAX_SIZE=10m`, `LOG_MAX_FILES=3`,
итого до 30 МБ на контейнер). Это существенно: nginx пишет в access-log URI
запроса, который задаёт клиент, — без ограничения перебор путей заполняет диск
(на этом хосте `/var` уже доходил до 100%, PostgreSQL уходил в recovery-цикл).
Проверить: `docker inspect cmdb-nginx-1 --format '{{.HostConfig.LogConfig}}'`.

## Интеграции (настраиваются в UI: «Администрирование» → «Синхронизация»)

| Источник | Что | Расписание (по умолчанию) |
|---|---|---|
| Zabbix | хосты → КЕ, аварии | hosts — каждые 3 ч, аварии — 60 с |
| Active Directory | рабочие станции → КЕ; `pwdLastSet` > 90 дн → archive | 1 раз в сутки (03:00) |

Синхронизации сериализуются `pg_advisory_xact_lock` и пишутся журналом
`sync_run`; ручной запуск — только admin.

## Безопасность (что уже сделано)

Пять блоков аудита закрыты (`SECURITY_REMEDIATION_PLAN.md`, журнал в конце):

1. **AuthN/AuthZ** — LDAP-escape (RFC 4515), rate-limit входа, запрет dev-заголовка
   `X-Username` в проде, RBAC на всех эндпоинтах.
2. **БД и секреты** — append-only `audit_log` + least-privilege роль `cmdb_app`,
   шифрование `license_key`, маскирование `***` для не-админов, шифрованные бэкапы.
3. **Производительность** — N+1 устранён, пул соединений, индексы (pg_trgm/GIN),
   `default_type_code`, обработчики 409/422.
4. **Инфраструктура** — non-root backend, healthcheck'и, nginx-заголовки
   (HSTS/CSP/XFO), таймауты импорта, `/metrics` только для приватных сетей.
5. **Приёмка** — RBAC-матрица, `pip-audit` + `npm audit --omit=dev` в CI,
   UI smoke admin/viewer, нагрузочный чек x5.

CI: GitHub Actions (тесты + аудит зависимостей + сборка образов + GHCR по тегам)
и эквивалентный `.gitlab-ci.yml`.

Повторный аудит (2026-10) дополнительно закрыл: отказ от известных dev-секретов и
dev-пароля сид-учёток в проде (плюс блокировка старта, если такой пароль уже в БД,
и запрет задать его через API администратора), определение клиентского IP только от
доверенных прокси, ограничение кардинальности меток и ротацию логов контейнеров.
Открытые пункты —
в [POST_AUDIT_IMPROVEMENT_PLAN.md](POST_AUDIT_IMPROVEMENT_PLAN.md) (этапы A–F).

## Структура репозитория

```
src/backend    FastAPI-приложение, миграции Alembic, тесты (pytest)
src/frontend   SPA (React + Ant Design), Dockerfile + nginx.conf, UI smoke
infra/         nginx, внутренний УЦ, скрипты бэкапа, мониторинг (prometheus/grafana)
alembic/       (в src/backend) ревизии схемы
docker-compose*.yml   основной стек + overrides: test, backup, monitoring
TZ_CMDB_Portal.docx   техническое задание (источник требований)
HANDOFF.md     журнал разработки по этапам («как это устроено», «как проверить»)
docs/samples/  примеры CSV для ручного импорта (КЕ по типам, ПО) + README
SECURITY_REMEDIATION_PLAN.md   план и журнал 5 блоков аудита
POST_AUDIT_IMPROVEMENT_PLAN.md план улучшений после аудита (этапы A–F)
UI_IMPROVEMENT_PLAN.md план улучшения интерфейса (этапы P0–P3)
infra/README.md  эксплуатация: TLS/УЦ, роли БД, бэкапы, hardening, порты
```

## Полезные ссылки

- [HANDOFF.md](HANDOFF.md) — состояние проекта, как запустить/проверить, история
- [infra/README.md](infra/README.md) — эксплуатация и инфраструктура
- [SECURITY_REMEDIATION_PLAN.md](SECURITY_REMEDIATION_PLAN.md) — аудит и DoD
- [POST_AUDIT_IMPROVEMENT_PLAN.md](POST_AUDIT_IMPROVEMENT_PLAN.md) — план улучшений
- [UI_IMPROVEMENT_PLAN.md](UI_IMPROVEMENT_PLAN.md) — анализ и план улучшения интерфейса