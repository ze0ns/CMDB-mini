# Handoff for CMDB Portal Project

## Goal
Build an internal web portal (CMDB) that provides:
- Centralized inventory of IT assets (servers, network devices, workstations, software, licenses).
- Automatic synchronization with Zabbix and Active Directory.
- Role‑based UI/UX with dashboards, topologies, and audit logs.
- Deployment-ready stack: FastAPI + PostgreSQL backend, React/Ant Design (or simple http-server) frontend.

Full requirements: `TZ_CMDB_Portal.docx` (source) and `TZ_CMDB_Portal.txt` (extracted plain text). The TЗ covers: scale (x5, ~5000 CI max), CI lifecycle, Zabbix API integration, AD/LDAP integration, software/license utilization, topology graph (React Flow/vis.js), audit trail, RBAC (Admin / Engineer / Helpdesk), performance (0.5s search, 1.5s graph), stack (FastAPI/DRF + PostgreSQL + React/Vue), HTTPS, daily backups (30-day retention).

## Current Progress (as of 2026‑10‑08, commit `9152958`)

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
4. **Infra baseline** (все три этапа уже используют это):
   - `docker-compose.yml` – `backend` (**host port 8010** → container 8000; bind-mount `./src/backend:/app`), `frontend` (3000), `db` (postgres:16-alpine, `cmdb_user`/`cmdb_pass`/`cmdb_db`, volume `pgdata`).
   - `src/backend/requirements.txt` – fastapi, uvicorn[standard], sqlalchemy, alembic, **psycopg[binary]**, pydantic, pyzabbix, ldap3, **apscheduler**, python-dotenv.
   - `src/frontend/` – placeholder http-server (`public/` dir does NOT exist yet — create before building frontend container).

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

### Не сделано (остаток продукта)
- Auth is a stub: `X-Username` header only, no real AD/LDAP login (Этап 4).
- No frontend pages (Dashboard, CI list, CI card, topology, admin panel) — Этап 6. NOTE: модуль лицензий (утилизация + алерты) уже готов на бэкенде (`/api/assets/...`), из плана Этапа 6 остаётся только UI.
- No automated tests (pytest), no CI/CD pipeline files (`.github/workflows` absent) — Этапы 7–8. Есть ручной smoke: `python -m scripts.smoke_integrations`.

## What Worked
- Extraction of docx content via Python `zipfile` + `xml.etree.ElementTree` (read `word/document.xml`, collect `w:t` nodes). `pandoc`/`docx2txt` are NOT installed in this environment.
- FastAPI + SQLAlchemy + docker-compose skeleton builds the foundation for all backend tasks.

## What Didn’t Work (don’t repeat)
- `pandoc`, `docx2txt` unavailable — use the Python zip/xml approach for docx.
- Don't assume npm/node tooling is preinstalled globally — frontend Dockerfile uses node image.
- Read tool rejects binary files (docx); always extract via script.

## Next Steps (in order)
1. ~~**Database models & migrations**~~ — DONE (Stage 1, commit `8c5e509`).
2. ~~**Core API**~~ — DONE (Stage 2, commit `a844145`).
3. ~~**Integrations**~~ — DONE (Stage 3, commit `a2304f5`).
4. **Auth & RBAC (Этап 4)** – AD/LDAP аутентификация (ldap3 bind), JWT-сессии, заменить заглушку `X-Username` в `app/deps.py::get_current_user`; 3 роли (Admin, Engineer, Helpdesk) уже есть в `models.Role` и проверяются через `require_role(...)`.
5. **Frontend (Этап 6)** – React + Ant Design (Vite): Dashboard, CI table with filters, CI card, topology graph (React Flow/vis.js, ≤1.5s), admin panel. Create `src/frontend/public/` first. Backend endpoints готовы и задокументированы в Swagger (`/docs`).
6. ~~**License module**~~ — DONE on backend (Stage 2): utilization + 30-day alerts; остался только UI.
7. **Testing (Этап 7)** – pytest + FastAPI TestClient; sync tests already have injection points (`client=`/`conn=` in integrations); E2E.
8. **CI/CD + deploy (Этап 8)** – GitHub Actions/GitLab CI, HTTPS, daily PostgreSQL backups (30 days), monitoring (Prometheus/Grafana).

## How to run & verify (для следующего агента)
```bash
cd /srv/cmdb
docker compose up -d --build          # backend: http://localhost:8010 (docs: /docs)
docker compose run --rm backend alembic upgrade head   # миграции
docker compose run --rm backend python -m app.seed     # типы/атрибуты/пользователи (идемпотентно)
docker compose run --rm backend python -m scripts.smoke_integrations  # smoke интеграций
curl http://localhost:8010/healthz    # {"status":"ok","db":"ok"}
```
RBAC в dev: передавай заголовок `X-Username: admin|engineer|helpdesk`.
Полезно: `docker compose logs backend | tail -50` — там traceback'и ошибок.

## Key decisions already made
- Stack: FastAPI + SQLAlchemy 2.1 + PostgreSQL 16 + **psycopg3** (`psycopg[binary]`); Alembic for migrations.
- Backend URL in dev: **http://localhost:8010** (host port 8000 occupied by unrelated service `/srv/notes_ai_service` — do not kill it).
- Dev-контейнер backend монтирует `./src/backend:/app` — изменения кода подхватываются без пересборки образа (нужен restart).
- Frontend: React + Ant Design по плану; текущий скелет — placeholder http-server.
- Docker Compose for local/staging (2 vCPU / 4 GB RAM target).
- Language of UI/docs: Russian (per TЗ).
- Scope: internal IT-department-only portal; graph only for critical chain Бизнес-сервис → ПО → Сервер → Сетевое устройство (no graph for PCs).

## File Locations (for future agents)
- `/srv/cmdb/HANDOFF.md` – this handoff document.
- `/srv/cmdb/TZ_CMDB_Portal.txt` – extracted requirements (read this, not the docx).
- `/srv/cmdb/src/backend/` – backend (FastAPI in `app/`, `db.py`, Dockerfile, requirements).
- `/srv/cmdb/src/frontend/` – frontend (placeholder package.json + Dockerfile).
- `/srv/cmdb/docker-compose.yml` – backend + frontend + postgres.

## Contact & Escalation
- Lead Architect: [Name]
- DevOps Lead: [Name]
- Project Manager: [Name]

---
*This document is generated automatically by the OpenCode Handoff skill.*
