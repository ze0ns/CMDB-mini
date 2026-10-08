# Handoff for CMDB Portal Project

## Goal
Build an internal web portal (CMDB) that provides:
- Centralized inventory of IT assets (servers, network devices, workstations, software, licenses).
- Automatic synchronization with Zabbix and Active Directory.
- Role‑based UI/UX with dashboards, topologies, and audit logs.
- Deployment-ready stack: FastAPI + PostgreSQL backend, React + Ant Design frontend.

Full requirements: `TZ_CMDB_Portal.docx` (source) and `TZ_CMDB_Portal.txt` (extracted plain text). The TЗ covers: scale (x5, ~5000 CI max), CI lifecycle, Zabbix API integration, AD/LDAP integration, software/license utilization, topology graph (React Flow/vis.js), audit trail, RBAC (Admin / Engineer / Helpdesk), performance (0.5s search, 1.5s graph), stack (FastAPI/DRF + PostgreSQL + React/Vue), HTTPS, daily backups (30-day retention).

## Current Progress (as of 2026‑10‑08, commit `b644bbd`)

### Done
1. **Requirements Analysis** – TЗ extracted from `TZ_CMDB_Portal.docx` and parsed into `TZ_CMDB_Portal.txt`.
2. **Implementation Plan** – Detailed phased plan created and confirmed by user (kick‑off → design → backend → frontend → testing → deployment → monitoring).
3. **Git repository** at `/srv/cmdb`, branch `main`, identity `ci@example.com` / `CI Bot`. Full history:
   - `6a1164e` Initial project scaffolding
   - `79c2eb6` Adjust Dockerfiles and frontend package
   - `17c17b8` / `89e4da4` / `fba52b6` / `9152958` HANDOFF updates
   - `8c5e509` **Stage 1**: ORM models, Alembic, initial migration
   - `a844145` **Stage 2**: Core API — CRUD, filters, audit, RBAC, graph, licenses
   - `a2304f5` **Stage 3**: Zabbix/AD integrations, scheduler, admin panel APIs
   - `db51f54` HANDOFF: run/verify guide
   - `51e9e8e` **Stage 4**: JWT auth, LDAP-bind mode, user management, HTTPS
   - `3c3d89a` HANDOFF: Stage 4
   - `b644bbd` **Stage 5**: frontend SPA (login, dashboard, CI registry/card), `/api/dashboard`, портал через HTTPS
4. **Infra baseline**:
   - `docker-compose.yml` – `backend` (**host port 8010** → container 8000; bind-mount `./src/backend:/app`), `nginx` (**80→443 TLS-терминатор**, см. `infra/nginx/cmdb.conf`), `frontend` (3000), `db` (postgres:16-alpine, `cmdb_user`/`cmdb_pass`/`cmdb_db`, volume `pgdata`).
   - `src/backend/requirements.txt` – fastapi, uvicorn[standard], sqlalchemy, alembic, **psycopg[binary]**, pydantic, pyzabbix, ldap3, **apscheduler**, **PyJWT**, python-dotenv.
   - `src/frontend/` – SPA React + Ant Design (Vite), сборка в Docker, nginx-прокси `/api` (см. Этап 5).

### Этап 1 завершён (2026‑10‑08, коммит `8c5e509`)
- **ORM-модели** в `src/backend/app/models.py`: `CIType`, `AttributeDef` (конструктор атрибутов), `CI` (статусы жизненного цикла `purchased/deployment/in_service/repair/archive`, JSONB-атрибуты, `zabbix_host_id`, `managed_by`), `Relationship` (M:N, уникальность src+dst+type), `Software`, `License` (типы personal/pool/subscription, `purchase_qty`, `expires_at`), `CISoftware` (назначение ПО на КЕ для утилизации), `Alarm` (кэш триггеров Zabbix), `User` (роли admin/engineer/viewer), `AuditLog`.
- **Alembic** настроен (`src/backend/alembic.ini`, `alembic/env.py`, URL из `DATABASE_URL`), первая миграция `3668d578ae99` применена — в БД 11 таблиц + `alembic_version`.
- **Smoke-тест ORM** прошёл: вставка CI/связи/ПО/лицензии/аудита, расчёт утилизации (10−1=9), очистка.
- **Исправления**: `psycopg2-binary` → `psycopg[binary]` (SQLAlchemy 2.1 по умолчанию требует psycopg3); в compose добавлен bind-mount `./src/backend:/app` (иначе миграции из `docker compose run` терялись); порт backend изменён на **8010:8000** (8000 занят чужим сервисом `/srv/notes_ai_service`); убран устаревший `version:` из compose; добавлен `.gitignore`.
- **Проверено**: `docker compose up -d` → `GET http://localhost:8010/healthz` возвращает `{"status":"ok"}`.

### Этап 2 завершён (2026‑10‑08, коммит `a844145`)
- **Core API** (`src/backend/app/routers/`):
  - `ci.py` — `GET/POST /api/ci` (фильтры q/type/status/os/ip + пагинация), `GET/PATCH/DELETE /api/ci/{id}` (карточка: связи, ПО+лицензии, аварии, история), `GET /api/ci/types` (типы с атрибутами), CRUD типов/атрибутов (только админ), `POST/DELETE` связей, `GET /api/ci/graph` (граф топологии, `build_ms` в ответе).
  - `assets.py` — CRUD ПО и лицензий, назначение ПО на КЕ, утилизация (`available = purchased − assigned`), `GET /api/assets/licenses/alerts` (дефицит + истекающие ≤30 дней).
  - `audit.py` — `GET /api/audit` с фильтрами; эндпоинтов удаления НЕТ (ТЗ 4.7).
- **Аудит** (`app/audit.py`): `log_action` + `log_model_changes` (старое/новое значение по каждому полю). Важно: история собирается **до** `flush()` (после flush SQLAlchemy очищает историю — это уже учтено во всех update-эндпоинтах).
- **RBAC-заглушка** (`app/deps.py`): пользователь по заголовку `X-Username` (из таблицы `user`), `require_role(...)` → 403. Полная AD-аутентификация — Этап 4.
- **Seed** (`python -m app.seed`, идемпотентен): 6 типов КЕ, 21 атрибут, пользователи admin/engineer/helpdesk.
- **Миграция** `fe4600f16d05`: `ci.attributes` и `attribute_def.options` → JSONB (нужен для оператора `->>` в фильтрах).
- **Smoke-тест пройден**: фильтры по IP/OS/статусу/типу, поиск `q`, связи (409 на дубликат), утилизация 10−1=9, алерты (expiring=1), аудит create/update/mapping/delete, RBAC (аноним/чтение/запись/удаление), граф 2 nodes/1 edge. Перформанс: список ~21 мс, граф ~19 мс (ТЗ: 0.5с / 1.5с).
- **Исправленные по ходу ошибки**: `Query(default=...)` в `Annotated` запрещён → дефолты в сигнатурах; `require_role` должен возвращать `Depends(...)`; `astext` не работает с generic JSON → JSONB; `src_ci_id` в схеме связи должна быть optional (приходит из пути).

### Этап 3 завершён (2026‑10‑08, коммит `a2304f5`)
- **Zabbix** (`app/integrations/zabbix.py`): `sync_hosts` — импорт hosts/групп, маппинг Host Name→имя, Interfaces→ip/dns, Inventory→serial/os, отключённые узлы (status=1) → не импортируются/архив; `sync_alarms` — триггеры `value=1` c priority≥4 (High/Disaster) → таблица `alarm`, разрешённые → `state=ok`+`resolved_at`. Обе функции принимают `client=` для подмены в тестах.
- **AD** (`app/integrations/ad.py`): `sync_workstations` — paged_search по `(objectClass=computer)`, маппинг sAMAccountName (срез `$`)→имя, operatingSystem→attributes.os, description, managedBy (resolve DN→displayName), dNSHostName→dns; `pwdLastSet` (FILETIME 1601) старше `stale_days`(90) → статус `ARCHIVE` + `Notification` (дедупликация за сутки).
- **Планировщик** (`app/integrations/scheduler.py`): APScheduler (UTC), задачи перестраиваются из настроек при PUT (`reload_scheduler`): hosts — interval `sync_interval_hours`, alarms — interval `alarm_poll_seconds`, AD — cron в `sync_hour`. Запуск в lifespan FastAPI, останов при shutdown.
- **Панель администрирования** (`app/routers/admin.py`, префикс `/api/admin`): GET/PUT настроек Zabbix и AD (секреты маскируются `***` при чтении, PUT с `***` не затирает хранимое значение), ручные запуски `POST .../sync` и `.../alarms`, `GET /sync-runs` (журнал), `GET /notifications`, `POST /notifications/{id}/read`. Изменения настроек пишутся в audit_log.
- **Миграция** `f7f343809865`: таблицы `integration_setting` (key/value JSONB), `sync_run`, `notification`.
- **Smoke-тест** (`python -m scripts.smoke_integrations`, фейковые Zabbix/LDAP клиенты): импорт 2/3 узлов (отключённый пропущен), повторный запуск без дублей, только High попадает в аварии, привязка к CI, resolve→OK, ПК 120дн→Архив+уведомление, дедупликация уведомлений, 7 записей sync_run — ALL PASSED.
- **Проверено вживую**: настройки GET/PUT, маскировка токена/пароля, 403 для не-админа, ручной запуск при недоступном Zabbix → error корректно логируется в sync_run (не роняет API), планировщик добавляет/удаляет jobs при enabled.

### Этап 4 завершён (2026‑10‑08, коммит `51e9e8e`)
- **`app/security.py`**: pbkdf2_sha256 (390k итераций, солт, constant-time compare, dummy-хеш против timing); JWT HS256 (TTL 12ч, секрет из `AUTH_SECRET`, в dev — fallback из compose); настройки аутентификации в `integration_setting['auth']`; `authenticate(db, user, pass)` — режимы `local`/`ldap`, LDAP search-then-bind через подменяемую `ldap_authenticate` (тесты подставляют фейк), автосоздание LDAP-пользователей с `default_role`, синхронизация профиля из AD, `AuthUnavailable` (503) при недоступном LDAP vs `AuthError` (401); аудит LOGIN/LOGIN_FAILED (включая неудачные попытки).
- **`app/routers/auth.py`**: `POST /api/auth/login` (200/401/503), `GET /api/auth/me`, `POST /api/auth/change-password` (только local-учётки, 400 для LDAP).
- **`app/deps.py`**: `get_current_user` теперь из Bearer-JWT (401 при невалидном/просрочшем); `X-Username` остался dev-fallback'ом и **выключается** настройкой `allow_dev_header=false`; `require_auth` (401 без входа); `require_role` — 401 без входа, 403 без прав.
- **`main.py`**: все роутеры (кроме auth/login) включены с `dependencies=[Depends(require_auth)]` — весь API требует входа (ТЗ 7.3); CORS middleware (`CORS_ORIGINS`, дефолт localhost:3000).
- **Управление пользователями** (`/api/admin/users`, только ADMIN): список, создание (409 дубль), PATCH (роль/доступ/пароль; **защита от самоблокировки** — нельзя снять свою роль/доступ, 422), всё в аудите.
- **Настройки аутентификации** `GET/PUT /api/admin/integrations/auth` (auth_mode, ldap_*, default_role, allow_dev_header; пароль bind маскируется `***`).
- **HTTPS** (ТЗ 7.3): сервис `nginx` в compose, порты 80 (301→HTTPS) и 443; конфиг `infra/nginx/cmdb.conf` (TLS1.2/1.3, X-Frame-Options, proxy → backend:8000); сертификаты — `./infra/gen_cert.sh` (self-signed, в `.gitignore`: `infra/certs/`); dev-порт 8010 оставлен для отладки.
- **Миграция** `682ba3e5bd62`: `user.password_hash`, `user.auth_source` (server_default `local`), enum `audit_action` += LOGIN/LOGIN_FAILED. ВАЖНО: SQLAlchemy Enum хранит **имена** членов (`LOGIN`), не значения (`login`) — при добавлении значений enum в миграции использовать верхний регистр; `ALTER TYPE ... ADD VALUE` в psql нужно выполнять отдельными командами (в одной транзакции — «unsafe use of new value»).
- **Seed**: устанавливает локальные пароли admin/engineer/helpdesk (`SEED_USER_PASSWORD`, дефолт `cmdb-dev-pass`).
- **Smoke-тест** `python -m scripts.smoke_auth` — ALL PASSED: хеши, JWT (подделка/просрочка), local вход, аудит, LDAP через фейк (автосоздание, без дублей, 401/503, отключённый аккаунт).
- **Проверено вживую**: RBAC-матрица через Bearer (201/403/401), 401 на анонимное чтение API, dev `X-Username` работает пока `allow_dev_header=true`, самоблокировка 422, смена пароля, HTTPS-логин через `https://localhost`, редирект 80→443.

### Этап 5 завершён (2026‑10‑08, коммит `b644bbd`)
- **Фронтенд** `src/frontend/` — Vite + React 18 + Ant Design 5 (замена placeholder http-server):
  - Страницы: `Login` (POST `/api/auth/login`, Bearer-токен в localStorage, авто-редирект по 401), `Dashboard` (ТЗ 6.1), `CIList` (фильтры q/type/status в URL, серверная пагинация, поиск по имени/IP/ОС), `CICard` (атрибуты с лейблами из конструктора атрибутов, связи, ПО+лицензии с подсветкой ≤30 дн., аварии Zabbix, история аудита).
  - `src/api.js` — обёртка fetch (Bearer, единообразные ошибки из FastAPI `detail`, logout+redirect по 401); `src/auth.jsx` — AuthContext (восстановление сессии через `/api/auth/me`); `src/status.js` — русские метки/цвета статусов, severity, ролей. Меню пока общее — ролевое разграничение UI в Этапе 6.
  - Сборка: Docker multi-stage (`node:20-alpine` → `npm run build` → `nginx:1.27-alpine`, порт 3000): SPA-fallback `try_files` + обратный прокси `/api` → `backend:8000` (тот же origin — CORS не нужен).
  - **backend**: `GET /api/dashboard` (`app/routers/dashboard.py`): всего/по статусам/по типам КЕ, блоки лицензий (переиспользует `license_alerts`), критичные алармы (Disaster/High, `state=problem`, лимит 10).
  - **HTTPS-шлюз** (ТЗ 7.3): `infra/nginx/cmdb.conf` — `/` → `frontend:3000` (**портал на https://localhost**), `/api/`, `/docs`, `/redoc`, `/openapi.json`, `/healthz` → backend; стоковый `default.conf` удаляется командой nginx-сервиса в compose (конфликт server_name на :80). Dev-порт 3000 (plain HTTP) сохранён.
  - **UI smoke без браузера**: `src/frontend/scripts/ui_smoke.mjs` (jsdom исполняет бандл, ходит в реальный API): логин → дашборд → реестр → фильтр → карточка — ALL PASSED. Запуск: `cd src/frontend && npm i --no-save jsdom && node scripts/ui_smoke.mjs` (env `UI_BASE`/`UI_USER`/`UI_PASS`).
  - Проверено вживую: `https://localhost/` отдаёт SPA, логин через nginx-прокси, 401 на битый токен, `/ci/1` → index.html (SPA-fallback), редирект 80→443, `/docs` и `/healthz` через HTTPS.

### Не сделано (остаток продукта)
- Frontend-остаток (Этап 6): граф топологии (React Flow/vis.js), панель администратора (пользователи, настройки Zabbix/AD/аутентификации, журнал аудита, sync-runs/уведомления), CRUD КЕ/ПО/лицензий в UI (сейчас read-only), ролевое разграничение меню/кнопок по ролям, страница «Лицензии» с утилизацией.
- No automated tests (pytest), no CI/CD pipeline files (`.github/workflows` absent) — Этапы 7–8. Есть ручной smoke: `python -m scripts.smoke_integrations`, `python -m scripts.smoke_auth`, `node scripts/ui_smoke.mjs`.

## What Worked
- Extraction of docx content via Python `zipfile` + `xml.etree.ElementTree` (read `word/document.xml`, collect `w:t` nodes). `pandoc`/`docx2txt` are NOT installed in this environment.
- FastAPI + SQLAlchemy + docker-compose skeleton builds the foundation for all backend tasks.

## What Didn’t Work (don’t repeat)
- `pandoc`, `docx2txt` unavailable — use the Python zip/xml approach for docx.
- Frontend tooling IS available on host: node v20 + npm 10 (проверено) — локальный `npm run dev`/`build` возможны; в Docker используется node:20-alpine.
- Read tool rejects binary files (docx); always extract via script.

## Next Steps (in order)
1. ~~**Database models & migrations**~~ — DONE (Stage 1, commit `8c5e509`).
2. ~~**Core API**~~ — DONE (Stage 2, commit `a844145`).
3. ~~**Integrations**~~ — DONE (Stage 3, commit `a2304f5`).
4. ~~**Auth & RBAC (Этап 4)**~~ — DONE: JWT + local пароли + LDAP-bind режим, `require_auth` на всём API, управление пользователями, HTTPS (nginx). См. раздел «Этап 4».
5. **Frontend-остаток (Этап 6)** – React + Ant Design (готово в Этапе 5: логин, Dashboard, реестр КЕ, карточка): граф топологии (React Flow/vis.js, ≤1.5s), панель администратора (пользователи, настройки интеграций/аутентификации, аудит, sync-runs/уведомления), CRUD КЕ/ПО/лицензий в UI, страница «Лицензии» (утилизация + алерты), ролевое разграничение меню/кнопок. Backend-эндпоинты готовы и задокументированы в Swagger (`/docs`).
6. ~~**License module**~~ — DONE on backend (Stage 2): utilization + 30-day alerts; остался только UI.
7. **Testing (Этап 7)** – pytest + FastAPI TestClient; injection points уже есть (`client=`/`conn=` в интеграциях, `security.ldap_authenticate` подменяется в smoke_auth); E2E.
8. **CI/CD + deploy (Этап 8)** – GitHub Actions/GitLab CI, замена self-signed сертификата на внутренний CA, ежедневные бэкапы PostgreSQL (30 дней), мониторинг (Prometheus/Grafana).

## How to run & verify (для следующего агента)
```bash
cd /srv/cmdb
./infra/gen_cert.sh                   # self-signed TLS-сертификаты (один раз, в infra/certs/)
docker compose up -d --build          # backend: http://localhost:8010, портал: https://localhost, фронт dev: http://localhost:3000
docker compose run --rm backend alembic upgrade head   # миграции
docker compose run --rm backend python -m app.seed     # типы/атрибуты/пользователи+пароли (идемпотентно)
docker compose run --rm backend python -m scripts.smoke_integrations  # smoke интеграций
docker compose run --rm backend python -m scripts.smoke_auth          # smoke аутентификации
curl http://localhost:8010/healthz    # {"status":"ok","db":"ok"}
curl -k https://localhost/healthz     # HTTPS через nginx
# UI smoke (портал должен быть собран и запущен: docker compose up -d --build frontend)
cd src/frontend && npm i --no-save jsdom && node scripts/ui_smoke.mjs && cd -
```
Портал (Этап 5): `https://localhost` (self-signed → принять предупреждение) или dev `http://localhost:3000` —
логин `admin` / `cmdb-dev-pass`. SPA ходит в API по относительным путям `/api/...` (прокси nginx),
CORS не участвует.

Аутентификация (Этап 4):
```bash
# логин (dev-пароли: cmdb-dev-pass для admin/engineer/helpdesk, см. seed)
TOK=$(curl -s -X POST -H 'Content-Type: application/json' \
  http://localhost:8010/api/auth/login \
  -d '{"username":"admin","password":"cmdb-dev-pass"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')
curl -H "Authorization: Bearer $TOK" http://localhost:8010/api/auth/me
```
RBAC в dev: Bearer-токен (прод-путь) **или** заголовок `X-Username: admin|engineer|helpdesk`,
пока в настройках аутентификации `allow_dev_header=true` (по умолчанию; выключается через
`PUT /api/admin/integrations/auth`). Без токена/заголовка API возвращает 401.
Полезно: `docker compose logs backend | tail -50` — там traceback'и ошибок.

## Key decisions already made
- Stack: FastAPI + SQLAlchemy 2.1 + PostgreSQL 16 + **psycopg3** (`psycopg[binary]`); Alembic for migrations.
- Backend URL in dev: **http://localhost:8010** (host port 8000 occupied by unrelated service `/srv/notes_ai_service` — do not kill it).
- Dev-контейнер backend монтирует `./src/backend:/app` — изменения кода подхватываются без пересборки образа (нужен restart).
- Frontend: React 18 + Ant Design 5 + Vite; прод-сборка статична и раздаётся nginx-контейнером (порт 3000) с прокси `/api` → backend; локальный дев-сервер `npm run dev` (VITE_PROXY_TARGET, дефолт http://localhost:8010).
- Docker Compose for local/staging (2 vCPU / 4 GB RAM target).
- Language of UI/docs: Russian (per TЗ).
- Scope: internal IT-department-only portal; graph only for critical chain Бизнес-сервис → ПО → Сервер → Сетевое устройство (no graph for PCs).

## File Locations (for future agents)
- `/srv/cmdb/HANDOFF.md` – this handoff document.
- `/srv/cmdb/TZ_CMDB_Portal.txt` – extracted requirements (read this, not the docx).
- `/srv/cmdb/src/backend/` – backend (FastAPI in `app/`, `db.py`, Dockerfile, requirements).
- `/srv/cmdb/src/frontend/` – SPA (React+AntD): `src/pages/` (Login, Dashboard, CIList, CICard), `src/components/AppLayout.jsx`, `Dockerfile` (multi-stage→nginx), `nginx.conf` (SPA+прокси), `scripts/ui_smoke.mjs`.
- `/srv/cmdb/docker-compose.yml` – backend + nginx (TLS 80/443) + frontend (3000) + postgres.

## Contact & Escalation
- Lead Architect: [Name]
- DevOps Lead: [Name]
- Project Manager: [Name]

---
*This document is generated automatically by the OpenCode Handoff skill.*
