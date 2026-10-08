# Handoff for CMDB Portal Project

## Goal
Build an internal web portal (CMDB) that provides:
- Centralized inventory of IT assets (servers, network devices, workstations, software, licenses).
- Automatic synchronization with Zabbix and Active Directory.
- Role‑based UI/UX with dashboards, topologies, and audit logs.
- Deployment-ready stack: FastAPI + PostgreSQL backend, React/Ant Design (or simple http-server) frontend.

Full requirements: `TZ_CMDB_Portal.docx` (source) and `TZ_CMDB_Portal.txt` (extracted plain text). The TЗ covers: scale (x5, ~5000 CI max), CI lifecycle, Zabbix API integration, AD/LDAP integration, software/license utilization, topology graph (React Flow/vis.js), audit trail, RBAC (Admin / Engineer / Helpdesk), performance (0.5s search, 1.5s graph), stack (FastAPI/DRF + PostgreSQL + React/Vue), HTTPS, daily backups (30-day retention).

## Current Progress (as of 2026‑10‑08)

### Done
1. **Requirements Analysis** – TЗ extracted from `TZ_CMDB_Portal.docx` and parsed into `TZ_CMDB_Portal.txt`.
2. **Implementation Plan** – Detailed phased plan created and confirmed by user (kick‑off → design → backend → frontend → testing → deployment → monitoring). Tasks, owners, estimates were provided in conversation.
3. **Git repository initialized** at `/srv/cmdb` (branch `main`, commits `6a1164e` "Initial project scaffolding", `79c2eb6` "Adjust Dockerfiles and frontend package"). Git identity set locally: `ci@example.com` / `CI Bot`. Branch tracks `origin/main` (1 commit ahead at last check — verify push status).
4. **Project scaffolding created:**
   - `docker-compose.yml` – services: `backend` (port 8000), `frontend` (port 3000), `db` (postgres:16-alpine, user/pass/db: `cmdb_user`/`cmdb_pass`/`cmdb_db`, volume `pgdata`).
   - `src/backend/Dockerfile` – python:3.12-slim, installs `requirements.txt`, runs `uvicorn app.main:app --host 0.0.0.0 --port 8000`.
   - `src/backend/requirements.txt` – fastapi, uvicorn[standard], sqlalchemy, alembic, psycopg2-binary, pydantic, pyzabbix, ldap3, python-dotenv.
   - `src/backend/app/__init__.py`, `src/backend/app/main.py` – minimal FastAPI app with `GET /healthz`.
   - `src/backend/app/db.py` – SQLAlchemy engine/session, `DATABASE_URL` from env (default matches docker-compose), `Base`, `get_db()` FastAPI dependency.
   - `src/frontend/Dockerfile` – node:20-alpine.
   - `src/frontend/package.json` – currently just `npm start` → `npx http-server -p 3000 ./public` (devDependency `http-server`). NOTE: `public/` directory does NOT exist yet — create it before building frontend container.
   - Empty dirs: `db/`, `infra/` (placeholders for migrations/infra config).

### Этап 1 завершён (2026‑10‑08, коммит `8c5e509`)
- **ORM-модели** в `src/backend/app/models.py`: `CIType`, `AttributeDef` (конструктор атрибутов), `CI` (статусы жизненного цикла `purchased/deployment/in_service/repair/archive`, JSONB-атрибуты, `zabbix_host_id`, `managed_by`), `Relationship` (M:N, уникальность src+dst+type), `Software`, `License` (типы personal/pool/subscription, `purchase_qty`, `expires_at`), `CISoftware` (назначение ПО на КЕ для утилизации), `Alarm` (кэш триггеров Zabbix), `User` (роли admin/engineer/viewer), `AuditLog`.
- **Alembic** настроен (`src/backend/alembic.ini`, `alembic/env.py`, URL из `DATABASE_URL`), первая миграция `3668d578ae99` применена — в БД 11 таблиц + `alembic_version`.
- **Smoke-тест ORM** прошёл: вставка CI/связи/ПО/лицензии/аудита, расчёт утилизации (10−1=9), очистка.
- **Исправления**: `psycopg2-binary` → `psycopg[binary]` (SQLAlchemy 2.1 по умолчанию требует psycopg3); в compose добавлен bind-mount `./src/backend:/app` (иначе миграции из `docker compose run` терялись); порт backend изменён на **8010:8000** (8000 занят чужим сервисом `/srv/notes_ai_service`); убран устаревший `version:` из compose; добавлен `.gitignore`.
- **Проверено**: `docker compose up -d` → `GET http://localhost:8010/healthz` возвращает `{"status":"ok"}`.

### Не сделано (остаток продукта)
- No API endpoints beyond `/healthz`.
- No Zabbix/AD sync code, no audit trail, no auth.
- No frontend pages (Dashboard, CI list, CI card, topology, admin panel).
- No tests, no CI/CD pipeline files (`.github/workflows` absent).

## What Worked
- Extraction of docx content via Python `zipfile` + `xml.etree.ElementTree` (read `word/document.xml`, collect `w:t` nodes). `pandoc`/`docx2txt` are NOT installed in this environment.
- FastAPI + SQLAlchemy + docker-compose skeleton builds the foundation for all backend tasks.

## What Didn’t Work (don’t repeat)
- `pandoc`, `docx2txt` unavailable — use the Python zip/xml approach for docx.
- Don't assume npm/node tooling is preinstalled globally — frontend Dockerfile uses node image.
- Read tool rejects binary files (docx); always extract via script.

## Next Steps (in order)
1. ~~**Database models & migrations**~~ — DONE (Stage 1, commit `8c5e509`).
2. **Core API** – CRUD for CI/Software/License with filters + pagination (<0.5s), audit-log middleware.
3. **Integrations** – `sync_zabbix` (pyzabbix; initial import of hosts/groups, scheduled 2–4h, trigger status → «Авария»), `sync_ad` (ldap3; nightly OU scan, pwdLastSet > 90 days → status «Архив»).
4. **Auth & RBAC** – AD/LDAP authentication, 3 roles (Admin, Engineer, Helpdesk) via FastAPI dependencies.
5. **Frontend** – React + Ant Design (or Vite): Dashboard, CI table with filters, CI card, topology graph (React Flow/vis.js, ≤1.5s), admin panel. Create `src/frontend/public/` first.
6. **License module** – utilization formula: Available = Purchased − assigned CI count; 30-day expiry warnings on dashboard.
7. **Testing** – pytest + FastAPI TestClient; sync tests with mocked Zabbix/AD; E2E.
8. **CI/CD + deploy** – GitHub Actions/GitLab CI, HTTPS, daily PostgreSQL backups (30 days), monitoring (Prometheus/Grafana).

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
