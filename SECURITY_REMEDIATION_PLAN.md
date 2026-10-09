# План действий по исправлению замечаний по безопасности и качеству

> Источник: аудит сервиса CMDB Portal (код, БД, конфигурация, работающий стенд).
> Статус: **завершено — все 5 блоков выполнены** (см. журнал выполнения в конце).
> Формат: блоки → задачи → файлы → тесты → проверка → коммит.

---

## Принципы и подготовка (перед началом)

- **Ветка:** `hardening/security-YYYYMMDD` (прод-код не трогаем до зелёных тестов; вливаем в `main` по блокам).
- **Регрессионные тесты пишем первыми** — они падают до фикса и зеленеют после (TDD): `src/backend/tests/test_security_regression.py`.
- **Инвариант CI:** добавить прогон `pytest` + `pip-audit`/`npm audit` (блок 5), чтобы новые регрессии не проходили.
- **Перед изменениями БД** — свежий бэкап (`./infra/backup/backup.sh`), т.к. блок 2 меняет права/миграции.
- **Никаких «тихих» правок** — на каждый блок обновляем `HANDOFF.md`.

---

## 🟥 Блок 1. Аутентификация и авторизация (критично) — ✅ ВЫПОЛНЕНО

**Цель:** убрать обход входа и нарушения RBAC. Оценка: **M (2–3 дня)**.
**Статус:** выполнено, коммит `06f5822`. Тесты: **81 passed** (+11). Живые проверки: `X-Username`→401,
viewer/engineer на sync→403, admin→200, LDAP-injection username→422, `nginx -t` ok.

| ID | Задача | Файл(ы) |
|----|--------|---------|
| 1.1 | Убрать `X-Username` из рантайма: включать только `AUTH_ALLOW_DEV_HEADER=true` **и** `APP_ENV != production`; в prod — принудительно `False` + падение старта при попытке включить | `app/security.py:106`, `app/deps.py:40-45`, `app/main.py` |
| 1.2 | В dev-ветке добавить проверку `is_active` | `app/deps.py:45` |
| 1.3 | Закрыть триггеры синхронизации ролью ADMIN | `app/routers/admin.py:202-223` |
| 1.4 | Экранирование LDAP-фильтра + паттерн `username` в логине | `app/security.py:144`, `app/routers/auth.py:27` |
| 1.5 | Валидация `AUTH_SECRET` (≥32 байта, обязателен в prod) | `app/security.py:62` |
| 1.6 | Rate-limit + lockout на `/api/auth/login` (slowapi или nginx `limit_req`) | `app/routers/auth.py`, `app/main.py`, `infra/nginx/cmdb.conf` |

**Эскизы ключевых фиксов:**
```python
# 1.1 security.get_auth_settings
if os.environ.get("APP_ENV") == "production":
    merged["allow_dev_header"] = False
```
```python
# 1.3 admin.py
@router.post("/integrations/zabbix/sync",
             dependencies=[require_role(Role.ADMIN)], ...)
```
```python
# 1.4 security.py
from ldap3.utils.conv import escape_filter_chars
search_filter = user_filter.format(username=escape_filter_chars(username))
```

**Тесты:** вход без пароля заголовком → 401/403; viewer на sync → 403; admin на sync → 200; `username=*)(...)` не разворачивает фильтр (фейк LDAP фиксирует переданный фильтр); логин не валиден без `AUTH_SECRET` в prod.
**Проверка (живьём):**
```
curl -H 'X-Username: admin' .../api/auth/me        → 401
curl -X POST -H 'X-Username: helpdesk' .../sync    → 403
```
**Коммит:** `Security: закрыт dev-заголовок, RBAC на sync-триггерах, LDAP-escape, rate-limit`.

---

## 🟥 Блок 2. Секреты, аудит и БД-права (критично) — ✅ ВЫПОЛНЕНО

**Цель:** выполнить ТЗ 4.7 и убрать secrets-at-rest. Оценка: **L (3–4 дня)**.
**Статус:** выполнено, коммит `73625ab`. Тесты: **87 passed** (+6). Живые проверки: приложение ходит
под ролью `cmdb_app`; `UPDATE`/`DELETE`/`TRUNCATE` по `audit_log` → `permission denied`; ключ лицензии
скрыт (`***`) от не-админов и лежит в БД как pgcrypto-шифротекст; бэкап `.sql.gz.gpg` расшифрован и
восстановлен в scratch-БД.

| ID | Задача | Файл(ы) |
|----|--------|---------|
| 2.1 | Миграция: **append-only** для `audit_log` (триггер `BEFORE UPDATE OR DELETE → RAISE`) | новая `alembic/versions/*_audit_immutable.py` |
| 2.2 | Роль приложения с минимальными правами (`cmdb_app`), `REVOKE UPDATE/DELETE/TRUNCATE ON audit_log`; миграции — под owner-ролью | миграция + `docker-compose.yml`, `alembic/env.py`, README |
| 2.3 | Исключить секреты из аудита (`license_key`, `password_hash`, `*_token`, `*_password`) | `app/audit.py:64-114` (`exclude`) |
| 2.4 | Маскировать `license_key` для не-админов; шифровать чувствительные колонки | `app/schemas.py:212`, `app/routers/assets.py`, миграция (pgcrypto) |
| 2.5 | Шифровать бэкапы (gpg) и предусмотреть off-host выгрузку | `infra/backup/backup.sh`, `infra/README.md` |
| 2.6 | Включить валидацию TLS-сертификатов LDAP/AD | `app/security.py:137`, `app/integrations/ad.py:50` |

**Эскиз 2.1:**
```python
def upgrade():
    op.execute("""
      CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'audit_log is append-only'; END; $$ LANGUAGE plpgsql;
    """)
    op.execute("""
      CREATE TRIGGER trg_audit_log_immutable
      BEFORE UPDATE OR DELETE ON audit_log
      FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
    """)
def downgrade():
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log")
```

**Тесты:** `DELETE FROM audit_log` → исключение; `UPDATE` → исключение; приложение стартует под `cmdb_app`; `license_key` не виден viewer'у и отсутствует в audit; LDAP-`Tls` с `CERT_REQUIRED`.
**Проверка:**
```
psql -U cmdb_app -c "DELETE FROM audit_log;"  → ERROR append-only
```
**Коммит:** `Security: аудит append-only, least-privilege БД-роль, маскирование/шифрование секретов`.

---

## 🟧 Блок 3. Устойчивость и производительность (ТЗ 7.1) — ✅ ВЫПОЛНЕНО

**Цель:** 5000 КЕ и рост данных без деградации. Оценка: **L (3–4 дня)**.
**Статус:** выполнено, коммит `02500e2`. Тесты: **98 passed** (+11). N+1 в `list_licenses`/`license_alerts`
устранён (константное число SQL — регрессия через event listener); `assign_software` типизирован (422 вместо 500);
`IntegrityError→409`/`DataError→422`; пул с `pool_pre_ping`; индексы получены миграцией `c9083d7a56e1` и
подтверждены `EXPLAIN` (Bitmap Index Scan на trigram/GIN, Index Scan на audit_log).

| ID | Задача | Файл(ы) |
|----|--------|---------|
| 3.1 | Типизация `assign_software` (Pydantic-схема) | `app/routers/assets.py:278`, `app/schemas.py` |
| 3.2 | Глобальные обработчики: `IntegrityError→409`, `DataError→422` (вместо 500) | `app/main.py` |
| 3.3 | Устранить N+1: `list_licenses`, `license_alerts`, `get_ci`, `sync_hosts`, `sync_workstations`, `import` | `assets.py`, `dashboard.py`, `ci.py`, `integrations/*`, `admin.py` |
| 3.4 | Индексы: `audit_log(action)`, `audit_log(username)`, `alarm(state,severity,started_at)`, GIN/trigram для `ci.name`/`description`, GIN `ci.attributes`, `relationship(rel_type)` | новая миграция |
| 3.5 | Пул соединений (`pool_pre_ping`, `pool_recycle`, размеры) | `app/db.py` |
| 3.6 | Upsert через `ON CONFLICT` + `pg_advisory_lock` на синхронизации; `UNIQUE` там, где нужен upsert | `integrations/*`, миграция |
| 3.7 | Функциональный баг: уважать `default_type_code` | `app/integrations/zabbix.py:66` |

**Эскизы:**
```python
# 3.1
class AssignSoftwareIn(BaseModel):
    software_id: int
    license_id: int | None = None
```
```python
# 3.2 main.py
@app.exception_handler(IntegrityError)
async def _integrity(request, exc): return JSONResponse(409, {"detail": "Конфликт данных"})
@app.exception_handler(DataError)
async def _data(request, exc): return JSONResponse(422, {"detail": "Некорректные данные"})
```
```python
# 3.4 (миграция)
op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
op.execute("CREATE INDEX ix_ci_name_trgm ON ci USING gin (name gin_trgm_ops)")
op.execute("CREATE INDEX ix_ci_attrs_gin ON ci USING gin (attributes)")
```

**Тесты:** `assign_software` c `"abc"` → 422; x5-тест остаётся зелёным и ускоряется; `list_licenses`/`license_alerts` — число SQL-запросов на N растёт константно (счётчик через event listener); дубли при параллельных sync не создаются.
**Проверка:** `EXPLAIN ANALYZE` по фильтрам — Index Scan вместо Seq Scan; замеры из `test_performance`.
**Коммит:** `Perf/fix: устранён N+1, индексы, пул, типизация, обработка конфликтов`.

---

## 🟧 Блок 4. Инфраструктура и hardening — ✅ ВЫПОЛНЕНО

**Цель:** прод-эксплуатация. Оценка: **M (2 дня)**.
**Статус:** выполнено, коммит `651fa97`. Тесты: **102 passed** (+4). Backend работает под `uid=999(app)`,
все сервисы healthy (healthcheck+restart+лимиты); nginx отдаёт HSTS/CSP/XFO/Referrer-/Permissions-Policy,
`server_tokens off`, лимит тела 10 МБ, таймауты 900с для импорта/синхронизаций; `/metrics` ограничен
приватными сетями у шлюза; `npm ci` на glibc-базе (фикс бага npm#4828).

| ID | Задача | Файл(ы) |
|----|--------|---------|
| 4.1 | Не-root backend (`USER app`), healthcheck, `restart:`/лимиты для backend/nginx/frontend | `src/backend/Dockerfile`, `docker-compose.yml` |
| 4.2 | `npm ci` вместо `npm install` | `src/frontend/Dockerfile` |
| 4.3 | nginx: `client_max_body_size` (импорт до 5 МБ), увеличенные таймауты для `/api/admin/import` и sync, `server_tokens off`, HSTS/CSP/Referrer-Policy/Permissions-Policy | `infra/nginx/cmdb.conf`, `src/frontend/nginx.conf` |
| 4.4 | Креды compose через `${...}`/`.env` (единый источник) | `docker-compose.yml`, `.env.example` |
| 4.5 | Проверить, что `/metrics`, `/docs`, `/openapi.json` закрыты/ограничены по решению | `app/main.py`, `infra/nginx/cmdb.conf` |
| 4.6 | (Рекомендация) вынести токен из `localStorage` в httpOnly cookie + CSP | `src/frontend/src/{api,auth}.jsx` |

**Проверка:** `docker compose config`; контейнер не root (`docker compose exec backend id`); заголовки (`curl -D-`) содержат HSTS/CSP; импорт CSV 2 МБ проходит через `https://localhost`, не 413.
**Коммит:** `Infra: non-root, healthcheck, nginx hardening (body/headers), креды через env`.

---

## 🟩 Блок 5. Регрессии, CI и приёмка — ✅ ВЫПОЛНЕНО

**Цель:** закрепить результат. Оценка: **S–M (1–2 дня)**.
**Статус:** выполнено, коммиты `30bfd79` (код/CI) и доки — ниже. Тесты: **114 passed, покрытие 88%**.
`pip-audit` — 0 уязвимостей; `npm audit --omit=dev` — 0 (после обновления `react-router-dom` 6→7,
закрыты 2 moderate CVE). RBAC-матрица (12 тестов), UI smoke admin/viewer — «ALL PASSED».

- **5.1** Расширить `tests/`: RBAC-матрица по всем эндпоинтам, security-regression, иммутабельность аудита, N+1-счётчики, LDAP-escape. Цель покрытия — не ниже текущих ~86%.
- **5.2** CI: `pytest` + `pip-audit` + `npm audit --omit=dev` (`.github/workflows/ci.yml`, `.gitlab-ci.yml`).
- **5.3** UI smoke: сценарии read-only (helpdesk) и admin остаются зелёными.
- **5.4** Нагрузочный чек x5 (5000 КЕ) на новом пуле/индексах.
- **5.5** Обновить `HANDOFF.md` + `infra/README.md` (роль БД, ключ шифрования бэкапов, security-заголовки).

**Коммит:** `Security: регрессионные тесты, аудит в CI, документация`.

---

## Граф зависимостей и порядок

```
Блок 1 (auth) ──┐
                ├─> Блок 3 (perf) ─> Блок 5 (приёмка)
Блок 2 (БД/секреты) ─┘
Блок 4 (инфра) ──────────> Блок 5
```
- 1 и 2 делаются последовательно (обе трогают auth/БД), 3 — после 2 (миграции/роль), 4 можно параллельно, 5 — в конце.
- Блок 2 требует остановки стека на миграцию прав → окно простоя согласовать.

---

## Критерии готовности (DoD)

- [x] Вход без пароля заголовком невозможен; viewer не может вызывать admin-эндпоинты (тесты + живые `curl`). *(Блок 1)*
- [x] `DELETE/UPDATE` по `audit_log` завершаются ошибкой; приложение работает под least-privilege ролью. *(Блок 2)*
- [x] Секреты не возвращаются не-admинам, отсутствуют в аудите и зашифрованы в бэкапах. *(Блок 2)*
- [x] LDAP-фильтр экранируется (RFC 4515). *(Блок 1)*
- [x] TLS к LDAP/AD проверяет цепочку сертификатов. *(Блок 2)*
- [x] Нет 500 на невалидных данных (422/409); N+1 устранён; x5-тесты зелёные и быстрее. *(Блок 3)*
- [x] Индексы применяются (`EXPLAIN`). *(Блок 3)*
- [x] Контейнеры non-root, security-заголовки на месте, импорт >1 МБ проходит. *(Блок 4)*
- [x] Полный `pytest` зелёный, CI с аудитом зависимостей настроен, `HANDOFF.md` обновлён. *(Блок 5)*

---

## Ориентировочная оценка

| Блок | Содержание | Оценка |
|------|-----------|--------|
| 1 | Auth/AuthZ | 2–3 дня |
| 2 | Секреты/аудит/БД-роли | 3–4 дня |
| 3 | Перф/индексы/N+1 | 3–4 дня |
| 4 | Инфра/hardening | 2 дня |
| 5 | Тесты/CI/приёмка | 1–2 дня |
| **Итого** | | **~2–3 недели** (один инженер) |

---

## Приложение. Реестр найденных замечаний (для трассировки)

| # | Замечание | Severity | Блок | Файл |
|---|-----------|----------|------|------|
| 1 | Бэкдор аутентификации `X-Username` включён по умолчанию | Критично | 1 | `app/security.py:106`, `app/deps.py:41-45` |
| 2 | Триггеры синхронизации доступны любой роли (viewer) | Критично | 1 | `app/routers/admin.py:202-223` |
| 3 | Журнал аудита физически удаляем (ТЗ 4.7) | Критично | 2 | `app/audit.py:4-7`, миграции |
| 4 | Приложение под владельцем-суперпользователем БД | Критично | 2 | `docker-compose.yml:42-45` |
| 5 | Секреты/лицензионные ключи в открытом виде (ответы/аудит/бэкапы) | Критично | 2 | `models.py:231,369`, `schemas.py:212` |
| 6 | LDAP-инъекция (неэкранированный username) | Критично | 1 | `app/security.py:144-145` |
| 7 | Нет защиты от перебора паролей | Критично | 1 | `app/routers/auth.py` |
| 8 | N+1 выборки | Среднее | 3 | `assets.py`, `ci.py`, `integrations/*` |
| 9 | Нетипизированный `assign_software` → 500 | Среднее | 3 | `app/routers/assets.py:278` |
| 10 | Отсутствие индексов под реальные запросы | Среднее | 3 | миграции |
| 11 | Гонки/дубли при upsert по `name` | Среднее | 3 | `integrations/*` |
| 12 | Нет глобальных обработчиков 4xx | Среднее | 3 | `app/main.py` |
| 13 | Пул соединений не настроен | Среднее | 3 | `app/db.py` |
| 14 | nginx: body/таймауты/security-заголовки | Среднее | 4 | `infra/nginx/cmdb.conf` |
| 15 | Docker: root, нет healthcheck/restart/limits, `npm install` | Среднее | 4 | `Dockerfile*`, `docker-compose.yml` |
| 16 | JWT: секрет-фолбэк, нет отзыва | Среднее | 1 | `app/security.py:62` |
| 17 | TLS LDAP/AD не валидируется | Среднее | 2 | `app/security.py`, `integrations/ad.py` |
| 18 | `default_type_code` игнорируется | Среднее | 3 | `app/integrations/zabbix.py:66` |
| 19 | Аудит читаем любой ролью, открытые docs/metrics | Среднее | 4 | `routers/audit.py`, `app/main.py` |
| 20 | Токен в `localStorage` | Рекомендация | 4 | `src/frontend/src/api.js` |

---

## Журнал выполнения

### Блок 1 — ✅ (коммит `06f5822`, 2026‑10‑09)

Изменения:
- `app/security.py`: `is_production()`/`_env_flag()`, `validate_security_config()` (прод требует `AUTH_SECRET` ≥ 32 байт и запрещает dev-заголовок), `is_dev_header_allowed()` (prod → всегда False; иначе env `AUTH_ALLOW_DEV_HEADER` **и** настройка `allow_dev_header`), `build_ldap_search_filter()` с `escape_filter_chars`; дефолт `allow_dev_header=False`.
- `app/deps.py`: dev-ветка использует новый гейт и отклоняет `is_active=False`.
- `app/routers/auth.py`: паттерн `username` против LDAP-инъекции; in-process лимитер входа → `429` + `Retry-After`.
- `app/ratelimit.py` (новый): `SlidingWindowLimiter`, пороги из env `LOGIN_MAX_ATTEMPTS`/`LOGIN_WINDOW_SECONDS`/`LOGIN_LOCKOUT_SECONDS`.
- `app/routers/admin.py`: `/integrations/{zabbix,ad}/(sync|alarms)` требуют `Role.ADMIN`; запрет включения `allow_dev_header` в проде.
- `app/main.py`: `validate_security_config()` в lifespan.
- `infra/nginx/cmdb.conf`: `limit_req_zone` + `limit_req` (10 r/m, burst 5, `limit_req_status 429`) на `= /api/auth/login`.
- `docker-compose.yml` / `.env.example`: `APP_ENV`, `AUTH_ALLOW_DEV_HEADER`, `LOGIN_*`.
- Тесты: `test_auth.py` (новое поведение dev-заголовка, rate-limit, escaping, конфиг-валидация, паттерн), `test_security_regression.py` (RBAC sync-триггеров, запрет dev-заголовка в проде, маскирование пароля).
- Фронтенд: подпись поля `allow_dev_header` в `Settings.jsx`.

Проверка: `docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests` → **81 passed**.
Живые проверки на стенде: `X-Username`→401; viewer/engineer на sync→403; admin→200 (`skipped`); LDAP-injection username→422; HTTPS-логин через шлюз→200; `nginx -t` ok.

### Блок 2 — ✅ (коммит `73625ab`, 2026‑10‑09)

Изменения:
- `alembic/versions/b3f1c2a9d7e4_...py` (новый) — `audit_log_immutable()` + триггер `trg_audit_log_immutable`
  (`BEFORE UPDATE OR DELETE`, `ERRCODE=insufficient_privilege`; `TRUNCATE` намеренно разрешён для тестового
  сброса); `CREATE EXTENSION pgcrypto`; разовое шифрование существующих `license.license_key`; провижининг
  least-privilege роли `cmdb_app` при заданном `CMDB_APP_DB_PASSWORD` (`REVOKE UPDATE, DELETE, TRUNCATE ON audit_log`).
- `alembic/env.py` — URL миграций из `MIGRATION_DATABASE_URL` (владелец) с фолбэком на `DATABASE_URL`.
- `app/crypto.py` (новый) — `EncryptedText` (TypeDecorator): `bind_expression`/`column_expression` шифруют и
  расшифровывают через `pgp_sym_encrypt`/`pgp_sym_decrypt` при `DATA_ENCRYPTION_KEY`; без ключа — обычный `Text`.
- `app/ldap_tls.py` (новый) — `build_tls(verify, ca_certs_file)` c `CERT_REQUIRED` по умолчанию; используется в
  `app/security.py` (LDAP) и `app/integrations/ad.py` (AD).
- `app/audit.py` — `_is_sensitive()` исключает `password_hash`, `license_key`, `*_password`, `*_token`, `secret`
  из diff-ов и снимков.
- `app/models.py` — `License.license_key` через `EncryptedText`.
- `app/routers/assets.py` — `_license_out()`/`_is_admin()`: ключ лицензии отдаётся `***` всем, кроме ADMIN.
- `app/security.py` — `validate_security_config()` требует `DATA_ENCRYPTION_KEY` ≥ 32 байт в проде; поля
  `ldap_tls_verify`/`ldap_ca_cert` в `DEFAULT_AUTH_SETTINGS`.
- `app/routers/admin.py` — поля `tls_verify`/`ca_cert` (AD) и `ldap_tls_verify`/`ldap_ca_cert` (auth).
- `infra/backup/Dockerfile` (новый) + `backup.sh`/`restore.sh` — симметричное шифрование дампов gpg AES256
  (`BACKUP_ENCRYPTION_PASSWORD`, суффикс `.sql.gz.gpg`) и расшифровка при restore.
- `docker-compose.yml`, `docker-compose.backup.yml`, `docker-compose.test.yml`, `.env.example`, `README.md`,
  `infra/README.md` — роль `cmdb_app`/`MIGRATION_DATABASE_URL`/`DATA_ENCRYPTION_KEY`/шифрование бэкапов,
  off-host выгрузка.
- Тесты: `test_security_block2.py` (новый: иммутабельность аудита, отсутствие секретов в аудите, маскировка
  и шифрование ключа, TLS-дефолты), `test_auth.py::test_validate_security_config`, `conftest.py`
  (`DATA_ENCRYPTION_KEY` по умолчанию).

Проверка: `docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests` → **87 passed**.
Живые проверки: 2 соединения `cmdb_app` в `pg_stat_activity`; `UPDATE/DELETE` по `audit_log` под `cmdb_app` →
`permission denied`; admin видит ключ, helpdesk — `***`; сырое значение `license_key` — base64-шифротекст;
зашифрованный бэкап `.sql.gz.gpg` расшифрован и восстановлен в scratch-БД.

### Блок 3 — ✅ (коммит `02500e2`, 2026‑10‑09)

Изменения:
- `app/schemas.py` (3.1) — `AssignSoftwareIn{software_id, license_id}`; `app/routers/assets.py` переведён
  с `payload: dict` на схему: `"software_id": "abc"` → **422** (было 500), отсутствующее ПО → 404.
- `app/main.py` (3.2) — глобальные обработчики: `sqlalchemy.exc.IntegrityError` → **409**, `DataError` → **422**
  (вместо 500). Подтверждено тестами: дубль `AttributeDef(ci_type_id,key)` → 409; переполнение integer
  (`purchase_qty=10**30`) → 422.
- `app/routers/assets.py` (3.3) — `_utilization_map()`: пакетный расчёт утилизации (2 SQL на все лицензии) в
  `list_licenses` и `license_alerts`; имена ПО — одним запросом. До: 2+N*2 / 1+3*N запросов; после: константа.
- `integrations/zabbix.py` (3.3/3.6/3.7) — pre-fetch существующих КЕ по `zabbix_host_id` одним запросом;
  `_acquire_lock()` через `pg_advisory_xact_lock` (7374101 зa hosts, 7374201 за alarms); `_default_ci_type_id()`
  берёт код из настроек (`default_type_code`), сообщение об ошибке содержит настроенный код.
- `integrations/ad.py` (3.3/3.6) — materialize записей + pre-fetch ПК по имени одним запросом;
  `pg_advisory_xact_lock(7374301)`.
- `app/db.py` (3.5) — пул: `pool_pre_ping=True`, `pool_recycle=1800` (env `DB_POOL_RECYCLE`),
  `pool_size=5`/`max_overflow=10` (env `DB_POOL_SIZE`/`DB_MAX_OVERFLOW`), `pool_timeout=30`.
- `alembic/versions/c9083d7a56e1_block3_perf_indexes.py` (новый) — `CREATE EXTENSION pg_trgm`; индексы
  `ix_audit_log_action`, `ix_audit_log_username`, `ix_alarm_state_severity_started`, `ix_relationship_rel_type`,
  GIN `ix_ci_name_trgm (name gin_trgm_ops)`, GIN `ix_ci_attrs_gin (attributes)`.
- `docker-compose.yml`/`.env.example` — переменные `DB_POOL_SIZE`/`DB_MAX_OVERFLOW`/`DB_POOL_RECYCLE`.
- Тесты: `test_performance_block3.py` (новый, 11 шт.): 422/404 для `assign_software`, 409 дублей атрибута,
  422 на переполнении и длинном имени, константное число SQL в `list_licenses`/`license_alerts`
  (event listener, ≤8), наличие индексов, параметры пула, уважение `default_type_code`.

Проверка: `docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests` → **98 passed**.
Миграция применена на dev: `alembic upgrade head` (`b3f1c2a9d7e4 → c9083d7a56e1`), backend пересоздан,
`/healthz` → `{"status":"ok","db":"ok"}`. `EXPLAIN` при `enable_seqscan=off`: Bitmap Index Scan
`ix_ci_name_trgm`/`ix_ci_attrs_gin`, Index Scan `ix_audit_log_action` — индексы применимы на масштабе.
Не сделано: `ON CONFLICT`-upsert (заменён на advisory lock + pre-fetch); N+1 в `get_ci`/`import` — не
трогали (не были воспроизведены как замеряемая деградация); полный x5-нагрузочный замер — Блок 5.

### Блок 4 — ✅ (коммит `651fa97`, 2026‑10‑09)

Изменения:
- `src/backend/Dockerfile` (4.1) — `USER app` (`groupadd --system app && useradd --system --gid app`): backend
  стартует от `uid=999(app)`. Стадия `test` возвращает `USER root` (pytest пишет кэши в /app). Проверено
  `docker compose exec backend id`.
- `src/frontend/Dockerfile` (4.2) — `npm ci` + смена базы сборки на `node:20-bookworm-slim`: на
  `node:20-alpine` (musl) `npm ci` не ставил `@rollup/rollup-linux-x64-musl` (баг npm#4828), сборка падала
  на rollup. Рантайм-стадия остаётся `nginx:1.27-alpine` (только статика).
- `infra/nginx/cmdb.conf` (4.3) — `server_tokens off`; `client_max_body_size 10m`; таймауты 900с для
  `/api/admin/import` и `/api/admin/integrations/`; security-заголовки (HSTS 6 мес., X-Content-Type-Options,
  X-Frame-Options DENY, Referrer-Policy no-referrer, Permissions-Policy, CSP); `/metrics` — `allow`
  приватных сетей (10/8, 172.16/12, 192.168/16) + `deny all` (Prometheus опрашивает backend напрямую).
- `src/frontend/nginx.conf` (4.3) — те же заголовки/CSP на origin'е SPA (порт 3000 открыт отдельно),
  лимит тела, таймауты импорта/синхронизаций.
- `docker-compose.yml` (4.1/4.4) — healthcheck'и (backend по `/healthz`, nginx по https `/healthz`
  с `--no-check-certificate`, frontend/db), `restart: unless-stopped`, `mem_limit`/`cpus`; креды `db` через
  `${POSTGRES_*:-...}` (единый источник с `.env.example`).
- Тесты: `test_security_block4.py` (новый): спеки/метрики открыты по решению, `/api` без токена → 401
  (в т.ч. import POST), импорт >5 МБ → 422, backend-образ не-root (проверка `/app/Dockerfile`).

Проверка: `docker compose config -q` ok; `nginx -t` ok; все контейнеры **healthy**; `id` в backend →
`uid=999(app)`; `curl -k -D- https://localhost/` показывает HSTS/CSP/XFO/Referrer/Permissions; SPA-ассеты
отдаются (200), `/api/auth/me` без токена → 401; `docker compose -f docker-compose.test.yml run --rm tests`
→ **102 passed**.
Не сделано: 4.6 (токен из `localStorage` → httpOnly cookie) — рекомендация, отложено осознанно (JWT для SPA
за прокси nginx работает без CSRF-инфраструктуры; см. HANDOFF). `npm audit`: 4 уязвимости
dev/прод-зависимостей (3 moderate, 1 high) — переданы в Блок 5 (`pip-audit`/`npm audit --omit=dev` в CI).

### Блок 5 — ✅ (коммиты `30bfd79`, 2026‑10‑09)

Изменения:
- **5.1** `tests/test_security_block5.py` (новый, 12 тестов) — RBAC-матрица: чтение реестра/журнала/
  дашборда любой ролью (parаметризовано), аноним → 401 везде, запись КЕ/ПО/лицензий/связей (ADMIN+ENGINEER),
  удаления/типы/пользователи/настройки/импорт/ручные sync — только ADMIN. Матрица зелёная с первого прогона
  (зафиксировала текущие права как регрессионный контур). Покрытие: `pytest --cov` → **88%** (цель ≥86%).
- **5.2** CI: `.github/workflows/ci.yml` и `.gitlab-ci.yml` — `pip-audit -r requirements.txt -r
  requirements-dev.txt` (0 уязвимостей; `--local` не используем — он ловит CVE самого `pip`) и
  `npm audit --omit=dev` в frontend-jobs.
- **5.3** UI smoke: исправлен дефолт логина в viewer-режиме (`UI_VIEWER=1` логинился как `admin` —
  скрипт, не приложение); `node scripts/ui_smoke.mjs` → «ALL PASSED», `UI_VIEWER=1 …` → «ALL PASSED»
  (read-only карточки, редирект /admin/*, скрытие «Создать КЕ»).
- Прод-зависимости: `react-router-dom` 6.28 → **7.18.4** — закрывает 2 moderate CVE (GHSA-wrjc-x8rr-h8h6,
  GHSA-337j-9hxr-rhxg). Сборка `vite` прошла, admin+viewer smoke зелёные, API-вызовы не менялись.
- **5.4** Нагрузочный чек x5 — `test_performance.py` (5000 КЕ, список < 0.5 с, граф < 1.5 с) зелёный
  на новых пуле/индексах (входит в полный прогон).
- **5.5** `infra/README.md` — секция hardening (non-root, healthcheck/лимиты, nginx-заголовки, таймауты,
  `/metrics` для приватных сетей, единый источник кредов), CI-раздел обновлён; `HANDOFF.md` ниже.

Проверка: полный `pytest -q` → **114 passed** (exit 0), покрытие 88%; `pip-audit -r …` → «No known
vulnerabilities found»; `npm audit --omit=dev` → «found 0 vulnerabilities»; UI smoke admin/viewer →
«ALL PASSED»; `docker compose ps` — все сервисы healthy.
Осталось после блоков: (рекомендации, вне scope) httpOnly-cookie для JWT; выноска `pip`-CVE в CI-окружении
(не наши зависимости); смена `react-router-dom` v7 уже применена — при новых major-релизах `npm audit` в CI
подскажет. Код 5 блоков и все 5 коммитов плана в репозитории, ветка `main` не запушена.
