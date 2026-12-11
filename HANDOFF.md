# Handoff for CMDB Portal Project

## Goal
Build an internal web portal (CMDB) that provides:
- Centralized inventory of IT assets (servers, network devices, workstations, software, licenses).
- Automatic synchronization with Zabbix and Active Directory.
- Role‑based UI/UX with dashboards, topologies, and audit logs.
- Deployment-ready stack: FastAPI + PostgreSQL backend, React + Ant Design frontend.

Full requirements: `TZ_CMDB_Portal.docx` (source) and `TZ_CMDB_Portal.txt` (extracted plain text). The TЗ covers: scale (x5, ~5000 CI max), CI lifecycle, Zabbix API integration, AD/LDAP integration, software/license utilization, topology graph (React Flow/vis.js), audit trail, RBAC (Admin / Engineer / Helpdesk), performance (0.5s search, 1.5s graph), stack (FastAPI/DRF + PostgreSQL + React/Vue), HTTPS, daily backups (30-day retention).

---

## Session Handoff — 2026-12-11: экспорт ВСЕХ параметров КЕ из «Реестра КЕ» — ВЫПОЛНЕНО

Расширен серверный CSV-экспорт `GET /api/ci/export` (app/routers/ci.py):

1. **Динамическая колонка `cols=attrs`** — разворачивается во все ключи
   атрибутов (JSONB), присутствующие в **отфильтрованном** наборе
   (`jsonb_object_keys`, один SQL-запрос до стриминга, сортировка по ключу).
   Шапки берутся из конструктора атрибутов (`AttributeDef.label`, фолбэк —
   ключ). Дедупликация: ключи, уже выбранные фиксированными колонками
   (inv/location/bu_cod/ip/os), не дублируются. Форматирование значений:
   bool → «Да/Нет», dict/list → JSON-строка, None → "".
2. **Новые фиксированные колонки**: `type_code` («Код типа»),
   `updated_at` («Обновлено»), `zabbix_host_id` («Zabbix hostid»).
3. Дефолтный набор колонок и контракт существующих вызовов НЕ изменены
   (смоки/тесты R2-4 проходят как были).

Фронт (`pages/CIList.jsx`): `CSV_COLS_BASE` (старые 12 — прежний пресет
выбора) + 3 новые фиксированные + опция «Все атрибуты (динамически)»
(`attrs`); подсказка в модалке экспорта о динамическом разворачивании.

Тесты (+2, всего 339 passed): `test_ci_export_all_attributes` (шапки из
AttributeDef, Да/Нет, JSON-ячейка в кавычении csv.writer, фильтр наследуется,
дедупликация inv), `test_ci_export_new_fixed_columns`. Нюанс тестовой БД:
у типа `server` в тест-контейнере дефолтно НЕТ attribute_defs — валидация
атрибутов отключена (`if not defs: return`), поэтому тест сам создаёт дефы
(включая `inv`), иначе новый `inv`-атрибут КЕ отвергается 422.

Живая проверка: `cols=name,attrs&type=server` → шапка из реальных лейблов
(CPU (ядер), RAM (ГБ), Серийный номер, Инвентарный номер …).

Гейты: pytest 339 passed; eslint 0; vitest 28/28; build ✓; деплой
backend+frontend + рестарт nginx; smoke admin ALL PASSED; smoke viewer
ALL PASSED (первый запуск viewer-смоука дал транзитный node-error сразу
после деплоя, повторный — полный passed).

Незакоммиченный WIP (не трогать): `settings/ZabbixMappingCard.jsx`
(`emptyText="Правил пока нет"`); чужой WIP: `export.py`, `App.jsx`,
`AppLayout.jsx`, `DataTable.jsx`, `GlobalSearch.jsx`, `GroupedTable.jsx`,
`index.css`, `CICard.jsx`, `Dashboard.jsx`, `ItAssets.jsx`, `Licenses.jsx`,
`Login.jsx`, `Topology.jsx`, `Sync.jsx`, `status.js`, `.opencode/`.

---

## Session Handoff — 2026-12-10: «Администрирование → Сервисные токены» — ВЫПОЛНЕНО (`2092f55`)

Пользователь попросил «пункт в настройках, где можно получить сервисный JWT».
Функция уже существовала (карточка `IntegrationTokensCard` во вкладке
«Интеграции» настроек: выпуск с однократным показом, список, ротация, отзыв,
лимит 5). По уточняющему вопросу пользователь выбрал **отдельный пункт меню**,
сделано:

- новая страница `src/frontend/src/pages/admin/ServiceTokens.jsx` — обёртка
  (PageHeader + breadcrumbs + существующая карточка; единый источник, вкладка
  в настройках сохранена, смок №27 не затронут);
- роут `/admin/tokens` под `AdminRoute` в `App.jsx`;
- пункт «Сервисные токены» (иконка `KeyOutlined`) в `ADMIN_ITEMS` после
  «Настройки» — группа «Администрирование» и так рендерится только `isAdmin`.

**Техника коммита при чужом WIP:** `App.jsx` и `AppLayout.jsx` содержали
незакоммиченные правки темы/лейаутов (не мои). Порядок: рабочие копии
(WIP+мои правки) → `/tmp/opencode/*.wipmine.jsx`; `git checkout HEAD --` оба
файла; повторные правки только своих hunks на HEAD-версии (якоря импортов
отличаются: WIP переставил `ShoppingCartOutlined`); коммит; восстановление
рабочих копий из /tmp. В коммите — только мои 11 строк; WIP живёт в рабочем
дереве как прежде.

Гейты: eslint 0; vitest 28/28; vite build ✓; деплой frontend + рестарт nginx
(обязателен после пересоздания контейнеров — кэш IP upstream'ов);
smoke admin ALL PASSED; smoke viewer ALL PASSED. В контейнере подтверждён
чанк `ServiceTokens-C2mtN7G8.js`, index-хэш совпадает со свежей сборкой.

Незакоммиченный WIP пользователя (не трогать): `settings/ZabbixMappingCard.jsx`
(`emptyText="Правил пока нет"`), чужой WIP: `export.py`, `App.jsx` (тема),
`AppLayout.jsx` (лейаут), `DataTable.jsx`, `GlobalSearch.jsx`, `GroupedTable.jsx`,
`index.css`, `CICard.jsx`, `Dashboard.jsx`, `ItAssets.jsx`, `Licenses.jsx`,
`Login.jsx`, `Topology.jsx`, `Sync.jsx`, `status.js`, `.opencode/`.

---

## Session Handoff — 2026-12-10: одношаговый доступ «email → оборудование сотрудника» — ВЫПОЛНЕНО

Добавлены два способа получить список КЕ, закреплённых за сотрудником, зная
только его email (раньше требовалась цепочка «поиск по q → id → /cis»):

1. **Внутренний API:** `GET /api/employees/by-email/{email}/cis` — точное
   сопоставление email без учёта регистра (`lower(employee.email)`), строгая
   семантика (подстрока ≠ совпадение, в отличие от `q`). Ответ —
   `Page[CIOut]`, как у соседнего `/employees/{id}/cis` (общий хелпер
   `_cis_page`, учитывает fallback `managed_by` через `_responsible_filter`).
   Ошибки: 404 — email не найден; 409 — email у нескольких сотрудников
   (данные AD не гарантируют уникальность) с подсказкой уточнить по id;
   422 — пустое значение.
2. **Интеграционный API:** параметр `employee_email` в
   `GET /api/integration/v1/cis` (scope `ci:read`) — резолвится в
   `employee_id` по справочнику; неизвестный email / дубликат / пустое
   значение → 422. Теперь обязателен хотя бы один из трёх идентификаторов:
   `managed_by` / `employee_id` / `employee_email`.

Тесты (+3, всего 337 passed): `test_cis_by_email_exact_one_step`,
`test_cis_by_email_duplicate_returns_409` (tests/test_employees.py),
`test_v1_employee_email_exact` (tests/test_integration_cis.py).
Документация: `docs/guide_integration.md` — таблица параметров, пример
curl, таблица ошибок; отдельный гайд для потребителей —
`docs/guide_employee_cis_by_email.md` (оба способа, контракты ответов,
примеры с реальными данными, ограничения).

Известные ограничения (осознанно не закрывались): индекс по
`lower(email)` не создавался (справочник ~83 записи, seq-scan дёшев);
fallback-канал `managed_by` в `_responsible_filter` по-прежнему
регистрозависим (`==`), в отличие от нормализации в интеграционном `/cis`
— расхождение поведение существующих эндпоинтов не менял. RBAC: чтение
доступно любой аутентифицированной роли (как и раньше).

Гейты: pytest 337 passed; eslint 0; vitest 28/28; vite build ✓;
smoke admin ALL PASSED; smoke viewer ALL PASSED; деплой backend +
рестарт nginx (после пересоздания backend-контейнера nginx обязан
рестартаться — кэширует IP upstream'ов, без этого :443 даёт 502).
Живая проверка: `by-email/petrov_kv@ptgs.ru/cis` → 158 КЕ одним запросом.

Незакоммиченный WIP пользователя (не трогать): `settings/ZabbixMappingCard.jsx`
строка 145 — `emptyText="Правил пока нет"`; чужой WIP: `export.py`,
`App.jsx`, `AppLayout.jsx`, `DataTable.jsx`, `GlobalSearch.jsx`,
`GroupedTable.jsx`, `index.css`, `CICard.jsx`, `Dashboard.jsx`,
`ItAssets.jsx`, `Licenses.jsx`, `Login.jsx`, `Topology.jsx`, `Sync.jsx`,
`status.js`, `.opencode/`.

---

## Session Handoff — 2026-12-08: этап 5 improvement-плана — декомпозиция Settings.jsx — ВЫПОЛНЕНО (`163881a`)

Монолитный `src/frontend/src/pages/admin/Settings.jsx` (2111 строк) разбит на
13 файлов в новой директории `src/frontend/src/pages/admin/settings/`:

- `shared.jsx` — общие сущности: хук `useSettingsLoader(url, form)` и компонент
  `LifecycleSection({ title, stages, setStages })` (используются несколькими карточками);
- по одной карточке в файле: `ZabbixCard`, `ZabbixMappingCard`, `AdCard`, `AuthCard`,
  `OrgCard`, `InventoryCard`, `QrCard`, `CartLifecycleCard`, `CartInventoryCard`,
  `LifecycleCard`, `CartPagesCard`;
- `IntegrationTokensCard.jsx` — вместе со своими хелперами `TOKEN_FIELDS`,
  `DEFAULT_TOKEN_FIELDS` и `expiryCell` (внутри одного файла, намеренно не вынесены);
- `Settings.jsx` оставлен контейнером (~98 строк): Tabs + PageHeader + рендер карточек.

Правила разреза: поведение не менялось ни в одной строке — побайтовая сверка всех
17 объявлений (AST через espree) подтвердила эквивалентность с версией из HEAD.
Импорты в новых файлах генерируются автоматически по факту использования, только
необходимые; относительные пути (`../../api`) скорректированы на `../../../api`.

**Незакоммиченный WIP пользователя (не трогать):** в `settings/ZabbixMappingCard.jsx`
строка 145 — `emptyText="Правил пока нет"` вместо `"Правила не заданы"`. В коммит
вошёл оригинальный текст; правка пользователя сохранена как рабочее изменение.
Также незакоммичен чужой WIP: `export.py`, `App.jsx`, `AppLayout.jsx`, `DataTable.jsx`,
`GlobalSearch.jsx`, `GroupedTable.jsx`, `index.css`, `CICard.jsx`, `Dashboard.jsx`,
`ItAssets.jsx`, `Licenses.jsx`, `Login.jsx`, `Topology.jsx`, `Sync.jsx`, `.opencode/`.

Гейты пройдены: eslint (0 ошибок), vitest 28/28, vite build ✓,
smoke admin ALL PASSED, smoke viewer (UI_VIEWER=1) ALL PASSED. Бэкенд не менялся.

Осталось по improvement-плану: этапы 1–3 (пиннинг зависимостей, .gitignore,
разгрузка HANDOFF.md — сейчас файл содержит ~640 строк исторических сессий;
рекомендуется вынести в `docs/handoff-history/` и оставить актуальные ~2 секции)
и консолидация CI-воркфлоу.

---

## Session Handoff — 2026-12-07: массовое заполнение поля КЕ — ВЫПОЛНЕНО

В карточке «Инвентарные номера» (Настройки → «Документы и номера»)
появилась секция **«Массовое заполнение поля»**: один атрибут
устанавливается у всех КЕ под теми же фильтрами, что и выдача (тип КЕ,
подстрока имени, локация). Пустые фильтры — все КЕ.

Бэкенд: `POST /api/admin/inventory/set-field` (только ADMIN) в
`routers/admin.py`. Схемы `InventorySetFieldIn/Item/Failed/Out`.
`field` — ключ атрибута (regex `^[a-z][a-z0-9_]{0,63}$`), `value` —
строка; приводится к типу по AttributeDef (`_coerce_attr_value`:
integer/boolean/date/select/json/string). Инвентарные ключи
(`inv`/`inv_no`/`inventory_no`) → 422 (только генератор со счётчиком и
уникальностью). Атрибут не определён у типа → `skipped`; неверное
значение → `failed` с причиной; совпадение старого значения → `skipped`.
`dry_run` считает и откатывает транзакцию; при `updated==0` — rollback.
Каждая запись пишется в аудит (`log_action`, field_name/old/new).
Ответ: `{matched, updated, skipped, failed[], sample[], dry_run}`.

Фронт (`Settings.jsx`, `InventoryCard`): состояния
`setFieldKey/setValue/setting/fillResult`, `fieldOptions` (useMemo —
атрибуты выбранного типа, без инвентарных ключей), `onSetField(dryRun)`;
UI — Select поля, Input значения, «Предпросмотр», Popconfirm
«Заполнить», Alert с результатом и списком ошибок (до 5).

Тесты: `tests/test_inventory_set_field.py` — 3 (фильтры/аудит;
приведение типов/skipped/dry_run; guard 422/403). pytest 334, eslint 0,
vitest 28, vite build ✓; admin+viewer smoke ALL PASSED (в шаг 13k
добавлена проверка блока и контролов). Деплой: restart backend +
build/recreate frontend (200). Документация: `guide_cartridges.md` §7.2.

Коммит — только свои файлы (admin.py, test_inventory_set_field.py,
Settings.jsx — лишь свои строки, ui_smoke.mjs, guide_cartridges.md,
HANDOFF).

## Session Handoff — 2026-12-07: поле bu_cod в реестре и экспорте — ВЫПОЛНЕНО

Реестр КЕ: добавлена колонка «Код по БУ» (атрибут bu_cod; в живой
БД так подписан во всех типах). Значение читается из attributes.bu_cod,
пусто → «—». Колонка добавлена в COL_META (панель «Колонки») — по
умолчанию видима (hiddenCols в localStorage её не содержит).

Экспорт CSV: bu_cod добавлен в CSV_COLS фронта (чекбокс «МОЛ по
бух.учёт», по умолчанию отмечен) и в whitelist серверного
/api/ci/export (routers/ci.py: csv_headers + csv_value →
attributes.bu_cod). Заголовок CSV — «Код по БУ». export.py НЕ
трогали (там чужой WIP про метку deployment).

Тесты: test_api_contract.py::test_ci_export_bu_cod_column (создаёт деф
bu_cod при необходимости, КЕ с bu_cod=БУ-42, cols=name,bu_cod → шапка и
значение). pytest 331. Smoke: проверка колонки в реестре, наличия
чекбокса в модалке экспорта (12 колонок) и bu_cod в cols запроса;
admin+viewer ALL PASSED. Живой экспорт проверен curl:
«Имя;Код по БУ».

Коммит — только свои файлы (CIList.jsx, routers/ci.py,
test_api_contract.py, ui_smoke.mjs, HANDOFF).

## Session Handoff — 2026-12-04: массовая очистка поля в реестре КЕ — ВЫПОЛНЕНО

Реестр КЕ: выделение строк → кнопка «Очистить поле (N)» → модалка выбора
поля → POST /api/ci/bulk-clear. Чистятся: managed_by, description (NULL),
inv (все ключи inv/inv_no/inventory_no), location (location+locations),
attr:<key> (необязательные атрибуты типов и устаревшие ключи «нет в
конструкторе»). Имя/тип/статус и обязательные атрибуты не очищаются.

Backend (routers/ci.py): _clear_ci_field + bulk_clear_ci_field
(POST /api/ci/bulk-clear, admin/engineer). Семантика: пустое значение —
skipped (без аудита), обязательный атрибут/несуществующая КЕ — failed,
остальные обрабатываются (bulk не блокируется). Дубликаты ci_ids
игнорируются; лимит 2000. Аудит на каждую КЕ через log_model_changes
(username автора), managed_by дополнительно синхронизирует employee_id
(_sync_employee_link). Commit один на запрос.

Schemas: CIBulkClearIn (field pattern: managed_by|description|inv|location|
attr:<key>), CIBulkClearFailed, CIBulkClearOut{updated,skipped,failed}.

Frontend: components/BulkClearFieldModal.jsx (DataTable не нужен; Select с
showSearch; стандартные поля + defs выбранных типов без required и без
RESERVED-ключей + orphan-ключи из attributes; результат — Alert с
пропущенными/ошибками). CIList.jsx: состояние bulkClearOpen, красная
кнопка «Очистить поле (N)» в полосе выбора, модалка; onDone чистит выбор и
делает reload.

Тесты: tests/test_ci_bulk_clear.py (5) — managed_by/description + аудит и
skipped, inv все ключи, location оба ключа, required → failed без
изменения + optional чистится, валидация ([]/status/999999) и 403 viewer.
pytest 330. UI smoke шаг 28: 2 КЕ → выделение → «Очистить поле» →
«Описание» → «Очищено: 2» → description NULL в БД; admin+viewer ALL
PASSED. docs/guide_cartridges.md §9. Деплой: backend restart + frontend
build/recreate (оба 200).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 7 из 7 — ВЫПОЛНЕНО (`6ed7e6f`)

UI smoke-шаг 27 в scripts/ui_smoke.mjs (внутри if (!VIEWER)): открывает
«Настройки → Интеграции», выпускает токен через модалку (label
smoke-token-<ts>), ждёт модалку «Токен выпущен» (Alert «Скопируйте токен
сейчас» + полный JWT регуляркой eyJ…), закрывает «Готово», проверяет
строку в DataTable с ci:read, делает реальный GET
/api/integration/v1/responsibles (200), отзывает через Popconfirm
(строка исчезает), повторный GET → 401 и cache-control содержит
no-store. finally: удаление своих токенов по префиксу label через admin
API; тот же cleanup перед стартом (устойчивость после падений).
ГАТЧ: duplicate Cache-Control от nginx даёт header «no-store, no-store»
→ проверять .includes('no-store'), не строгим равенством.

docs/guide_integration.md: выпуск (роли, label/ttl/scopes/fields, ip=ПДн,
лимит 5, срок 1..365), curl, контракты /v1/cis (managed_by, employee_id,
match=exact|contains, status CSV, updated_since, page/page_size≤200,
AND), нормализация ФИО, /v1/responsibles (page_size≤500), ответы,
ротация в grace до exp и отзыв (мгновенный 401), коды 401/403/422/429,
rate-limit 60/мин на jti, no-store, эксплуатация и FAQ.

ФИЧА ЗАВЕРШЕНА (шаги 1–7). Коммиты: dc95557+f16f8e3 (1), 0b72a62+
1377987 (2), 086358c+41419ad (3), f6b4de2+0d74b5d (4), fe538b6+813e289
(5), d715914+5571c98 (6), 6ed7e6f (7). Гейты финала: pytest 325, eslint 0,
vitest 28, vite build ✓, admin+viewer smoke ALL PASSED, миграция
d8f3a1c62b47 накатана. Пуш — по слову «push» (сейчас ahead=37).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 6 из 7 — ВЫПОЛНЕНО (`d715914`)

UI карточки «Токены доступа к списку КЕ» в Settings.jsx, вкладка
«Интеграции» (<Col xs={24}> после AdCard/CartPagesCard). Компонент
IntegrationTokensCard (перед export default function Settings).

Список (DataTable, rowKey=jti, без пагинации): Назначение (label),
Выпущен (fmtDateTime), Срок (expiryCell: grace → Tag blue «grace до …»;
нет exp → «без срока»; <0 дней → red «истёк»; ≤7 → orange «через N дн.»;
иначе green), Использован (last_used_at или «—»), Права (Tag по scopes),
Отпечаток (sha_prefix + «…»), действия.

Выпуск: модалка (label required, ttl_days InputNumber 1..365, scopes
Select multiple = ci:read, fields Checkbox.Group; DEFAULT_TOKEN_FIELDS =
все кроме ip). После POST /api/admin/integration-token модалка выпуска
закрывается, открывается модалка «Токен выпущен»: Alert «Скопируйте токен
сейчас», полный JWT (Typography copyable, wordBreak break-all) + пример
curl (copyable). Полный JWT нигде не хранится — только sha256 на сервере.

Ротация: Popconfirm → POST /{jti}/rotate; строка в grace (grace_until) —
кнопка «Ротировать» disabled, бейдж «grace до …». Отзыв: Popconfirm
danger → DELETE /{jti} (следующий запрос 401). Ошибки —
AntdApp.useApp().message + ErrorState; при items.length >= max_tokens
кнопка выпуска disabled (счётчик «N/5» в заголовке).

ГАТЧ: eslint проекта запрещает destroyOnClose (antd 5.29) → destroyOnHidden;
прямой antd Table в страницах запрещён → DataTable.

КОММИТ ТОЛЬКО СВОИХ СТРОК: Settings.jsx — чужой WIP (одна строка
emptyText="Правил пока нет" у ZabbixMappingCard). Собрал blob =
worktree-файл с возвращённой чужой строкой, git hash-object -w,
git update-index --cacheinfo 100644,<blob>,path. В коммите 317 вставок,
0 удалений; чужая строка осталась в worktree (git status снова M — это
нормально, не коммитить её).

Гейты: eslint 0, vitest 28, vite build ✓; frontend build+recreate → 200;
admin+viewer smoke ALL PASSED.

ОСТАЛОСЬ (7): smoke-шаг выпуска/отзыва в scripts/ui_smoke.mjs (выпуск →
JWT показан один раз → список → отзыв → 401), docs/guide_integration.md
(выпуск, curl, параметры /v1, ревокация, лимиты), финальные гейты,
HANDOFF. Пуш — по слову «push» (сейчас ahead=35).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 5 из 7 — ВЫПОЛНЕНО (`fe538b6`)

Hardening. ratelimit.RequestRateLimiter (НОВЫЙ, рядом с
SlidingWindowLimiter): скользящее окно попаданий, БЕЗ блокировки ключа
целиком; check(key) -> 0 (учтено) или Retry-After = время до выхода
самого старого попадания из окна; max_keys + амортизированная уборка
(_tick/sweep_every). Глобальный integration_limiter:
INTEGRATION_RATE_LIMIT=60, INTEGRATION_RATE_WINDOW_SECONDS=60,
INTEGRATION_LIMITER_MAX_KEYS=10000 (env, .env.example).

routers/integration.integration_token порядок: decode+typ/sub → verify
(jti+sha) → INTEGRATION_REQUESTS.labels(jti).inc() (учитываются и
отклонённые) → integration_limiter.check(jti) → 429 + Retry-After →
touch_last_used → return payload со scopes/fields из записи.

integration_tokens.touch_last_used(db, entry): пишет last_used_at не чаще
раза в 60 с (prev из entry; иначе WAL на каждый GET), commit + rollback
при ошибке (логируется, выдача не падает). Легаси (entry['legacy']) —
no-op (нет tokens[]). В тесте last_used_at виден в GET admin-списка и не
меняется при втором запросе подряд.

main.py: @app.middleware('http') integration_no_store — для
request.url.path.startswith('/api/integration/') ставит
Cache-Control: no-store на ЛЮБОЙ ответ (200/401/403/429). Проверено
живьём: 401 несёт cache-control: no-store.

metrics.py: Counter cmdb_integration_requests_total{jti}. ГАТЧ: серия на
jti живёт до перезапуска процесса (кардинальность ограничена числом
выпущенных токенов за время жизни процесса; при необходимости перейти
на sha_prefix). /metrics отдаёт HELP/TYPE.

Миграция d8f3a1c62b47 (down_revision=b7e2f4a91c35): частичный индекс
ix_ci_managed_by_lower по lower(btrim(regexp_replace(managed_by,
'\s+',' ','g'))) WHERE managed_by IS NOT NULL — ускоряет match=exact
(contains LIKE '%…%' им не пользуется, ожидаемо). Добавлен и в
models.CI.__table_args__ (паритет). Накатана на dev (alembic upgrade
head), проверено pg_indexes.

Тесты 22 в tests/test_integration_cis.py (+4): no-store 401/200; лимит
3→4-й 429+Retry-After+чужой jti не задет+метрика>=4; last_used_at +
троттлинг; индекс существует. pytest 325. admin+viewer smoke ALL PASSED.

ОСТАЛОСЬ (6–7): (6) карточка «Токены доступа» в Settings.jsx (вкладка
«Интеграции»; ЧУЖОЙ WIP → git hash-object/update-index на свои строки;
DataTable, не прямой antd Table) — список (label/создан/срок/last_used/
sha_prefix/grace, бейдж «истекает через N дней»), выпуск (модалка:
label, ttl_days, scopes, fields-чекбоксы), показ JWT единожды + curl,
отзыв (Popconfirm), ротация; (7) расширить тесты/smoke-шаг,
docs/guide_integration.md (выпуск, curl, параметры /v1, ревокация,
лимиты), HANDOFF. Пуш — по слову «push» (сейчас ahead=33).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 4 из 7 — ВЫПОЛНЕНО (`f6b4de2`)

ПУТЬ: /api/integration/v1/{cis,responsibles}. Неверсионированный
/api/integration/cis УДАЛЁН (404) — потребителей не было, версия в URL
сейчас бесплатна. Роутер prefix=/api/integration/v1.

Нормализация ФИО: _norm_expr = lower(btrim(regexp_replace(col, r'\s+',
' ', 'g'))) — и для CI.managed_by, и для значения параметра
(_norm_value = ' '.join(split()).lower()). Т.о. «  петров   П. » ==
«Петров П.». match=Literal['exact','contains'] (default exact; прочее →
422). contains → norm.contains(value) (LIKE с экранированием).

GET /v1/cis: managed_by и/или employee_id (хотя бы один → иначе 422
«Укажите ответственного»); status=CSV ключей CIStatus (CIStatus(key),
неизвестный → 422); updated_since=datetime (naive → UTC, CI.updated_at
>=); page/page_size ≤200; ip ТОЛЬКО если 'ip' in token_payload['fields']
(иначе None). Отдельная авторизация прежняя (require_scope('ci:read')).

GET /v1/responsibles: grouped subquery (normalized, min(managed_by),
count(CI.id)) WHERE managed_by not null и btrim<>'' GROUP BY normalized;
q → HAVING norm.contains; employee_id = коррелированный scalar subquery
min(Employee.id) WHERE _norm_expr(Employee.full_name)==normalized (НЕ
JOIN — дубли ФИО не размножают строки); total = count групп; page_size
≤500. Схема IntegrationResponsibleOut (managed_by, normalized, count,
employee_id).

Тесты 18 в tests/test_integration_cis.py (+5): match exact/contains/422;
status CSV/bogus 422/updated_since; employee_id + обязательность; ip-
гейтинг (null без поля, значение при fields=['ip']); responsibles
(нормализация двух написаний в 1 строку count=2, employee_id, q,
пагинация, page_size 501→422). pytest 321. admin+viewer smoke ALL PASSED.
Живой стенд: OpenAPI только /v1; старый путь 404; v1 без токена 401,
пользовательский JWT → 401.

ОСТАЛОСЬ (5–7): (5) rate-limit по jti (app/ratelimit.py
SlidingWindowLimiter ~60/мин, 429+Retry-After) + Cache-Control: no-store
на /api/integration/* + метрика cmdb_integration_requests_total{jti} +
last_used_at (обновлять не чаще раза/мин) + опц. индекс
lower(managed_by) (down_revision=b7e2f4a91c35); (6) карточка «Токены
доступа» в Settings.jsx (чужой WIP → hash-object; DataTable); (7)
расширить тесты, smoke-шаг, docs/guide_integration.md. Пуш — по слову
«push» (сейчас ahead=31).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 3 из 7 — ВЫПОЛНЕНО (`086358c`)

Хранилище: app/integration_tokens.py, ключ integration_setting['ci_list'],
форма {"tokens":[{jti,label,sha,created_at,exp,ttl_days,scopes,fields,
last_used_at,grace_until,rotated_to}]}. Полный JWT НЕ хранится (только
sha256). MAX_TOKENS=5 primary (не-grace); истёкшие prune при issue.
Легаси {sha,label} читается/проверяется (jti='legacy', scopes из payload)
и заменяется списком при первой записи. Модуль НЕ коммитит — commit в
admin.py. clean_scopes/clean_fields: unknown → ValueError (422);
пусто/None → defaults. ip в ALLOWED_FIELDS, но в DEFAULT_FIELDS НЕТ.

Admin API (admin.py, перед якорем '# QR-коды', dependencies=
[require_role(Role.ADMIN)]): GET /api/admin/integration-token
(IntegrationCITokenList: issued,max_tokens,items; sha_prefix 8 симв.,
без JWT/full sha); POST (201, IntegrationCITokenIssued — token единожды;
409 TokenLimitError; 422 ValueError); DELETE /{jti} (200 {revoked};
404); POST /{jti}/rotate?ttl_days= (201; новый с тем же label/scopes/
fields; старый grace_until=свой exp + rotated_to, слот освобождён;
легаси/истёкший → 404). log_action entity_type='integration_token',
field_name issue/revoke/rotate, без значения токена.

Интеграционный роутер: integration_tokens.verify(db, token, payload) —
jti+sha (hmac.compare_digest) + _is_active(exp/grace); при успехе scopes/
fields берутся из записи, легаси scopes=None → из payload. Ошибка →
401 «Токен отозван, заменён или истёк». Схемы: IntegrationCITokenInfo,
IntegrationCITokenList, IntegrationCITokenIssued; IntegrationCITokenOut
УДАЛЕНА (потребителей не было). ГАТЧ: формат даты в API — 'Z' (Pydantic),
в БД — '+00:00' (isoformat) → в тестах сравнивать datetime, не строки.

Тесты 13 в tests/test_integration_cis.py (+6): issue/list/storage-no-jwt,
revoke, rotate-grace, limit-409, admin-only, validation. pytest 316.
admin+viewer smoke ALL PASSED. Живой стенд: anonymous 401 / engineer 403 /
admin 200 {issued:false,max_tokens:5,items:[]}; OpenAPI: 3 пути.

ОСТАЛОСЬ (4–7): (4) /api/integration/v1 + match=exact|contains +
employee_id + status (CSV ключей) + updated_since (CI.updated_at) +
GET /responsibles (DISTINCT lower(managed_by)+count) + ip ТОЛЬКО если 'ip'
в entry['fields'] (иначе null); (5) rate-limit по jti (app/ratelimit.py
SlidingWindowLimiter ~60/мин, 429+Retry-After) + Cache-Control: no-store +
метрика cmdb_integration_requests_total{jti} + last_used_at (не чаще
раза/мин); (6) карточка «Токены доступа» в Settings.jsx (чужой WIP →
hash-object; DataTable, не прямой antd Table); (7) расширить тесты, smoke-
шаг, docs/guide_integration.md. Пуш — по слову «push» (сейчас ahead=29).

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 2 из 7 — ВЫПОЛНЕНО (`0b72a62`)

Модель доверия: сервисные токены подписываются ОТДЕЛЬНЫМ ключом
INTEGRATION_JWT_SECRET (env, >=32 байта). Нет ключа → fallback на
AUTH_SECRET + log.warning при импорте (dev/CI; в проде задать).
security.get_integration_secret(); decode_integration_token() отдельно от
decode_token(). Issue_integration_token(name, ttl_seconds, scopes=None):
payload += typ='integration', scopes (default ['ci:read']), подпись
интеграционным ключом; возврат по-прежнему 4 значения.

deps.get_current_user: после decode, если payload['typ']=='integration' →
401 «Пользовательский вход не принимает сервисные токены интеграции»
(важно для fallback: общий секрет → подпись валидна, отсекает claim).
integration_token: decode_integration_token + требуются typ==sub=='integration'
+ sha из настройки. Новая require_scope(scope) → 403 «Недостаточно прав
токена: требуется scope 'X'»; список КЕ зависит от require_scope('ci:read').

ГАТЧИ: (1) fallback-режим (тесты: INTEGRATION_JWT_SECRET не задан) —
единственный способ проверить typ-отказ на пользовательском API; при
заданном отдельном ключе decode_token вернёт None раньше (generic 401).
(2) monkeypatch app.security._integration_secret работает: функции читают
модульный global при вызове. (3) 403 (scope) отличим от 401 (тип/отзыв).

Тесты +4 (tests/test_integration_cis.py, всего 7): claims; сервисный
токен → 401 на /api/auth/me, /api/ci, /api/employees; пустые scopes →
403; изоляция ключей (сервисный не декодируется основным, пользовательский
— интеграционным; эндпоинт работает своим). pytest 310. admin+viewer
smoke ALL PASSED. Живой стенд: user JWT на /api/integration/cis → 401
«Требуется сервисный токен интеграции»; /api/auth/me → 200.

ОСТАЛОСЬ (шаги 3–7): (3) ХРАНИЛИЩЕ {'tokens':[{'jti','label','sha',
'created_at','exp','scopes','fields','last_used_at'}]} + admin
GET/POST/DELETE/rotate (admin.py, якорь '# QR-коды: какие поля КЕ
кодируются'; IntegrationCIToken* в schemas готовы; /tmp/opencode/
patch_token_admin.py НЕ выполнять); (4) v1 + match/employee_id/status/
updated_since + /responsibles + ip по fields токена; (5) rate-limit по
jti + no-store + метрика + опц. индекс lower(managed_by); (6) карточка
«Токены доступа» в Settings.jsx (чужой WIP → hash-object); (7) тесты,
smoke, docs/guide_integration.md.

## Session Handoff — 2026-12-03: JWT интеграции — ШАГ 1 из 7 — ВЫПОЛНЕНО (`dc95557`)

Починено в заготовке: integration.py не импортировал func/select
(первый запрос → NameError 500); аннотация issue_integration_token
обещала 5 значений при 4; интеграционный роутер не был примонтирован —
смонтирован в main.py БЕЗ require_auth (своя схема: sub='integration' +
сверка sha256 из integration_setting['ci_list']); докстринг
IntegrationCITokenIssued перенесён первым выражением класса.

Тесты tests/test_integration_cis.py (3): 401 без токена (+
WWW-Authenticate), 401 на пользовательский JWT, 401 на мусорный Bearer
(ГАТЧ: значение Authorization в тестах — только ASCII, иначе
httpx UnicodeEncodeError), 401 при подменённом sha («отозван/заменён»),
happy-path по managed_by (точное, регистронезависимо, strip; ответ
inv/type/status), просроченный токен → 401. ГАТЧ: create_ci с
attributes={"inv":...} требует дефа inv → _ensure_inv_def (копия в
файле). Порядок FastAPI: подзависимости резолвятся раньше валидации
параметров эндпоинта → 401 до 422 (проверено).

ОСТАЛОСЬ (план в чате, шаги 2–7): (2) typ='integration'+scopes и
отдельный INTEGRATION_JWT_SECRET + явный отказ integration-токенов в
CurrentUser; (3) ХРАНИЛИЩЕ: сейчас ОДНА запись ci_list{sha,label} →
перейти к {'tokens':[…до 5]} (jti,label,sha,created_at,exp,scopes,
fields,last_used_at) + admin GET/POST/DELETE/rotate (вставить в
admin.py перед якорем '# QR-коды: какие поля КЕ кодируются';
IntegrationCIToken* в schemas уже готовы) — /tmp/opencode/
patch_token_admin.py НЕ выполнять, переписать; (4) v1 + match/
employee_id/status/updated_since + GET /responsibles + ip только если
в fields токена; (5) rate-limit по jti (app/ratelimit.py
SlidingWindowLimiter), Cache-Control: no-store, метрика
cmdb_integration_requests_total, опц. индекс lower(managed_by);
(6) карточка «Токены доступа» в Settings.jsx (вкладка «Интеграции»,
чужой WIP → hash-object стейдж); (7) расширение тестов + smoke-шаг +
docs/guide_integration.md.

Живой стенд: /api/integration/cis отвечает 401 и напрямую (:8010), и
через фронт-прокси (:3000) — для внешнего потребителя это значит
«доступен из сети через шлюз», отсюда обязательность шага 5.

Гейты шага 1: pytest 306, admin+viewer smoke ALL PASSED, backend
restart (фронт не менялся).

## Session Handoff — 2026-12-03: Этикетки КЕ — статус в фильтре по полю — ВЫПОЛНЕНО (`c313a84`)

Backend GET /api/ci: field=status — CIStatus по подстроке ключа
(val.lower() in st.value.lower() → CI.status.in_(hits)); не ключ →
false() (пусто, не 500). Импорт: from sqlalchemy import false.
Остальные ветки field не менялись.

Frontend Labels.jsx: fieldOptions += {value:'status', label:'Статус'}
(после inv; seen-множество отсекает одноимённый атрибут из defsList);
statusOptions = Object.entries(STATUS_META) (import из ../status —
файл чужой WIP, импорт без правки); контрол значения условный:
fieldKey==='status' ? Select(aria-label «Статус для этикеток», value
fieldValue||undefined) : Input.Search; onChange поля СБРАСЫВАЕТ
fieldValue (enum-ключ несовместим с произвольным текстом). Запрос —
тот же field+value (дебаунс 300мс общий).

pytest +1 test_list_field_filter_status — 303 passed. Smoke 23: после
inv-фильтра переключение на «Статус» (ждём именно Select по aria-label
— если бы остался текстовый инпут, шаг падает), «В ремонте» → КЕ: 0 и
карточки нет, «В эксплуатации» → tmp-КЕ вернулась.

Гейты: pytest 303, vitest 28, eslint 0, build; admin+viewer smoke ALL
PASSED; backend restart + frontend build+recreate. Docs: гайд §6 п.1.

ИНВ. НОМЕРА (2026-12-02): дубли разобраны, uq_ci_inventory_no накатан
на dev (`9d4f70f`) — см. прошлую секцию. Остаётся только JWT-фича
(38 строк schemas.py + security.py + routers/integration.py в working
tree, не коммитить в чужие фичи).

## Session Handoff — 2026-12-02: Инв. номера — дубли сняты + DB unique-индекс — ВЫПОЛНЕНО (`9d4f70f`)

1) ЖИВЫЕ ДУБЛИ РАЗОБРАНЫ (block снят):
   - ОС93-00177 #34/#1145 — развёл ВРУЧНУЮ пользователь ещё раньше
     (#1145 получил ОС93-00188; серийники/кабинеты разные — обе КЕ
     настоящие);
   - ОС2000000_01 #29 (MK-SW-Core, коммутатор) / #30 (Роутер MikroTik
     RB4011iGS+RM, BRAS) — два РАЗНЫХ устройства, удалять КЕ было
     нельзя; по решению юзера номер СНЯТ С ОБОИХ (PATCH attributes без
     ключа inv, прочие атрибуты сохранены; номер легаси — текущий
     шаблон МПЗЗ_93-{seq:5}). issued?only_duplicates → 0.
2) Индекс: alembic b7e2f4a91c35 (после d5b8e1f3a7c2) —
   CREATE UNIQUE INDEX uq_ci_inventory_no ON ci (COALESCE(NULLIF(
   attributes->>'inv',''), NULLIF(...'inv_no',''), NULLIF(...'inventory_no','')))
   — то же выражение, что читает приложение (кросс-ключевые дубли тоже
   ловит); NULLIF даёт NULL для '' → КЕ без номера не ограничены (301
   в dev). Паритет: models.CI.__table_args__ (Index+text) для create_all.
   НАКАТАНО НА DEV (docker compose run --rm backend alembic upgrade
   head; env.py берёт MIGRATION_DATABASE_URL — владелец БД). Проверка
   прямым UPDATE в BEGIN/ROLLBACK → duplicate key ✓. Миграция на
   дублях падает намеренно — на других окружениях сначала проверить
   issued?only_duplicates.

Тесты: issued-тест переписан (исторический дубль создать нельзя →
проверка legacy-ключа inv_no + IntegrityError при обходе API, запись
не меняется) + test_inventory_unique_index_in_schema. ВАЖНО: в тестах
`create_ci(..., attributes={"inv": ...})` требует дефа inv — зови
_ensure_inv_def (иначе 422 «Неизвестный атрибут»).

ГАТЧ ui_smoke: waitFor — СИНХРОННЫЙ предикат (Promise всегда truthy)
→ для проверок через API после клика свой poll-цикл (for + sleep).
Шаг 24 переписан на ассерты по --label-w/--label-h: сохранённый
дефолт живой (сейчас 50×30 — юзер сохранил с страницы), относительные
ожидания («карточка сожмётся») на нём ломались.

Гейты: pytest 302, vitest 28, eslint 0; admin+viewer smoke ALL PASSED;
backend restart + alembic upgrade (фронт не менялся). Docs: гайд §7.1.

Остаётся: JWT-фича незавершена (38 строк в schemas.py + security.py,
routers/integration.py — в working tree, не коммитить в чужие фичи).

## Session Handoff — 2026-11-18: Реестр КЕ — выделение → ИТ-Актив с составом — ВЫПОЛНЕНО (`b5b6560`)

Backend POST /api/it-assets/from-cis (ADMIN/ENGINEER): ItAsset +
ItAssetCI атомарно; ci_ids дедуп (dict.fromkeys), несуществующая КЕ →
422 со списком id, asset_code занят → 409, пусто → 422; маршрут
объявлен ДО /{asset_id} (конфликта нет: POST /{asset_id} не
существует). Аудит CREATE + MAPPING (перечень id ≤50).

Frontend: components/BulkAssetModal.jsx — suggestAssetName (ЭКСПОРТИРУЕТСЯ
для vitest): ровно один непустой managed_by → «РМ <ФИО>», иначе '';
владелец подставляется тем же. CIList: кнопка «Создать ИТ-Актив (N)» в
полосе выбора (canWrite && selectedKeys>0), onDone сбрасывает selCache/
selectedKeys.

ВАЖНОЕ ПРО ЖИВОЕ: настройка «labels» в БД теперь 50×30 (админ сохранил
с страницы) — smoke 24 зависел от дефолта, переписан на ассерты по
мм-переменным --label-w/--label-h (независимо от сохранённого).
ГАТЧ: waitFor в ui_smoke СИНХРОННЫЙ предикат (Promise === truthy!) —
для API-опроса после клика свой poll-цикл (for + sleep(250)).

Smoke 26: 2 tmp-КЕ с managed_by SMOKE-ВЛАДЕЛЕЦ-<ts> → /ci?q=SMOKE-RM- →
галочки tr.ant-table-row .ant-checkbox-input → кнопка → автоимя в
#? (ария «Название ИТ-актива») → переименовать в SMOKE-RM-Актив-<ts> →
Создать → GET /api/it-assets?q=SMOKE-RM- + detail (cis == {idA,idB});
cleanup: DELETE актива (admin-only!) и КЕ. Viewer: нет чекбоксов
строки/кнопки.

Гейты: pytest 300, vitest 28, eslint 0, build; admin+viewer smoke ALL
PASSED; backend restart + frontend build+recreate. Docs: гайд §8.

## Session Handoff — 2026-11-18: Этикетки КЕ — фильтр по конкретному полю КЕ — ВЫПОЛНЕНО (`ec6e443`)

Backend GET /api/ci: field= + value= (лимиты 64/128) в
_ci_conditions(field,value) — работает и для grouped. name/description/
managed_by — колонки; inv — or_(inv, inv_no, inventory_no ilike);
прочее — CI.attributes[key].astext ilike (bound-параметр — инъекция
невозможна; несуществующий ключ → пустая выборка, не 500). Пустой/
пробельный value → фильтр НЕ применяется.

Labels.jsx: Select «Поле (все)» (aria-label «Поле фильтра для
этикеток») + Input.Search «Значение поля» (aria-label «Значение поля
для этикеток»); fieldOptions = managed_by/name/inv + attribute_defs
типа (дубли ключей отброшены, defsList обёрнут в useMemo — иначе
exhaustive-deps warning); debounce 300мс (useDebouncedValue); params
field/value в GET /api/ci; смена типа сбрасывает fieldKey/fieldValue
(у нового типа свои атрибуты); Select disabled без типа, input —
без поля.

pytest +1 test_list_field_filter (колонки, legacy inv_no, атрибут ip,
подстрока → 2, пустое value, несуществующий ключ → 0): дефы inv/inv_no
для server создаём в тесте (seed их не содержит!). Smoke 23: поле
«Инвентарный №» + уникальное значение tmp-КЕ → КЕ: 1.

ФЛАК: первый viewer-прогон упал на «csv download anchor» (4d) —
повтор зелёный; укреплено: waitFor(!input.checked) после клика по
«Создано» перед экспортом. Если повторится — смотреть smokeReqs
(экспортный запрос вообще не уходил → клик не дошёл до React).

Гейты: pytest 299, vitest 26, eslint 0, build; admin+viewer smoke ALL
PASSED (viewer — второй прогон стабилен); backend restart + frontend
build+recreate. Docs: гайд §6 п.1 (фильтр по полю).

## Session Handoff — 2026-11-17: Реестр КЕ — выбор колонок в экспорте CSV — ВЫПОЛНЕНО (`6b0ea52`)

Backend /api/ci/export: параметр cols= (ключи через запятую), белый
список csv_headers (11 колонок: id,name,type,inv,location,status,ip,os,
managed_by,description,created_at), неизвестный ключ → 422, дедуп
с сохранением порядка, пустой cols → csv_default — СТАРЫЙ КОНТРАКТ
шапки не изменён (все старые клиенты/скрипты работают). Значения —
csv_value(key, r, status_labels); select НЕ сужается (superset колонок).
inv/location — паритет с реестром (fallback inv→inv_no→inventory_no,
locations→location), их в CSV раньше не было.

Frontend CIList.jsx: CSV_COLS (ключи=бэкенд), state exportOpen/
exportCols (все по умолчанию), кнопка открывает модалку «Экспорт CSV»
(Checkbox.Group, «Экспорт» disabled при пустом наборе), exportRows
шлёт cols=exportCols.join(',') и закрывает модалку при успехе.

Smoke 4d: модалка ≥11 чекбоксов, снять «Создано» → в cols нет
created_at, есть description. Гейты: pytest 298, vitest 26, eslint 0,
build; admin+viewer smoke ALL PASSED; deploy backend restart +
frontend build+recreate.

## Session Handoff — 2026-11-17: Реестр КЕ — колонка «Описание» (+CSV) — ВЫПОЛНЕНО (`1c1df55`)

Фронт-only по данным (description давно в CIOut/CI-модели): CIList.jsx
колонка после «Ответственного» (colKey 'description' в COL_META —
скрываемая через настройки колонок), ellipsis, значения с highlight,
пустое → «—». CSV-экспорт /api/ci/export: шапка «Описание» между
«Ответственный» и «Создано» (select CI.description + значения);
контракт-тест test_api_contract.py обновлён (+assert значения из
create_ci(description=...)).

Smoke 13k: колонка + значение tmp-КЕ (mk(n, description)); ГАТЧ:
при >50 КЕ в базе tmp-строки НЕ на странице 1 (сортировка по имени) —
навигация goto(`/ci?q=SMOKE-INV-<ts>`) через URL-параметр (useQueryState
читает из URL на монтировании). Промежуточный goto('/employees') перед
переходом в реестр — для remount сохранён.

Гейты: pytest 297, vitest 26, eslint 0, build; admin+viewer smoke ALL
PASSED; backend restart + frontend build+recreate.

## Session Handoff — 2026-11-17: Этикетки — инв. № внизу по центру + масштаб шрифта (%) — ВЫПОЛНЕНО (`3b2e640`)

LabelCard перестроен в колонку: .label-main (QR + .label-info) +
.label-inv (margin-top:auto, text-align:center, bold — прижата к низу
карточки фиксированной печатной высоты). Строка «Инвентарный номер: …»
из инфо-блока УБРАНА (items.filter key!=='inv'); QR кодирует как
раньше (buildQrPayload по полному items). Fallback inv→id сохранён
(нет номера — внизу ID КЕ).

Масштаб шрифта: labelLayout(size, fontScale) — fontScale в % (60–200,
DEFAULT_FONT_SCALE=100): БАЗОВЫЕ клипы адаптации сохранены (name
11–22, text 10–19), затем ×fs и АБСОЛЮТНЫЕ клипы 8–30/8–26; nameMm/
textMm (px/3.6, round 0.1) → cssVars --label-name-mm/--label-text-mm →
print-CSS var(...)!important вместо зашитых 3/3.5мм. Labels.jsx:
state fontScale/userChangedFont, InputNumber #label-font-scale
(min 60 max 200 step 10, addonAfter %), «По умолчанию» PUT
{width_mm,height_mm,font_scale}.

Backend: labels.py DEFAULT_SIZE+font_scale:100, FONT_RANGE=(60,200),
get_settings читает, save_settings(db,w,h,font_scale) валидирует
(ValueError → 422); admin.py LabelSizeSettings.font_scale default=100
(extra=forbid — старый клиент PUT без шрифта → 100; PUT admin-only).

Smoke: 23 — tmp-КЕ с attrs.inv (деф заводим) → assert .label-inv
содержит INV-…, .label-info НЕ содержит; 24 — 130% → infoPx/invPx
(inline style.fontSize) и --label-text-mm растут, 100% → возврат.
ГАТЧ: parseFloat(style.fontSize) работает и для px и для mm строк.

Гейты: pytest 297 (+tests/test_labels_settings.py: дефолт, PUT
130/без font_scale→100, 300/50→422, viewer→403), vitest 26, eslint 0,
build; admin+viewer smoke ALL PASSED; backend restart + frontend
build+recreate. Docs: гайд §6 (пункты: Этикетка-4, Размер шрифта-5,
Печать-6, Размер этикетки-7).

ЖИВЫЕ ДУБЛИ инв. номеров — всё ещё НЕ разобраны юзером (alembic
unique-индекс отложен). JWT-фича незавершена (см. ранние секции).

## Session Handoff — 2026-11-16: Этикетки КЕ — управляемые поля этикетки (вкл/выкл, включая ID КЕ) — ВЫПОЛНЕНО (`168c4ab`)

Раньше базовые строки этикетки печатались всегда, управляемы были
только доп. поля. Теперь: lib/qrPayload.js + BASE_LABEL_FIELDS
(name/id/inv; порядок = порядок на этикетке и в QR; тест-гард
соответствия BASE_LABEL_FIELDS ↔ baseLabelItems). Labels.jsx:
state baseSelected (дефолт все 3 — историческая этикетка не меняется),
toggleBase, чекбоксы «Поля этикетки:» ПЕРЕД «Доп. поля:»; LabelCard
фильтрует baseLabelItems по baseSelected → снятое поле исчезает И из
инфо-блока, И из QR-payload; name-чекбокс управляет .label-name;
проп baseSelected добавлен в вызов LabelCard. Снять можно все поля —
останется QR.

Smoke 23: uncheck «ID КЕ» (wrapper text trim().startsWith('ID КЕ'))
→ строка «ID КЕ: ${ciId}» пропадает с tmp-карточки; recheck →
появляется. Гейты: vitest 25, eslint 0, build; admin+viewer smoke ALL
PASSED; frontend build+recreate (backend не менялся). Docs: гайд §6
(перенумерованы пункты: Поля этикетки — 2, Доп. поля — 3).

ЖИВЫЕ ДУБЛИ инв. номеров (ОС2000000_01 #29/#30, ОС93-00177 #34/#1145)
— всё ещё НЕ разобраны юзером; alembic unique-индекс отложен. JWT-фича
незавершена (security.py/schemas.py/routers/integration.py в working
tree, patch_token_admin.py переписать: фейковый хелпер
issue_integration_token_from_security, пути /integrationstoken →
правильно: import из app.security, вставить GET/POST/DELETE
/api/admin/integration-token в admin.py перед якорем «# QR-коды: какие
поля КЕ кодируются», main.py mount integration.router БЕЗ require_auth
до auth.router).

## Session Handoff — 2026-11-16: Этикетки КЕ — фильтр локации — ВЫПОЛНЕНО (фронт-only)

Labels.jsx: Select «Локация (все)» (aria-label="Локация для этикеток",
опции GET /api/ci/meta → locations — те же, что глобальный фильтр
реестра), state location → GET /api/ci?type=…&location=… (существующий
параметр реестра — БЭКЕНД НЕ ТРОНУТ, деплой только frontend). cis deps
[typeCode, location]; при смене типа локация сохраняется (осознанно).
Smoke 23 расширен: tmp-КЕ получает locations (деф заводим при
отсутствии, select-тип → values[0], строковый → SMOKE-LOC-<ts> —
уникальное значение → фильтр даёт ровно 1); после типа: capture
«КЕ: N» до/после, assert after<=before И карточка tmp-КЕ на месте
(для select-случая values[0] может быть живой локацией — строгое
равенство не гарантируется, поэтому <=). ГАТЧ-самокритика: сначала
пересоздал frontend БЕЗ build (правки не попали) — деплой всегда
build+recreate одной командой.

Гейты: vitest 24, eslint 0, build; admin+viewer smoke ALL PASSED
(23: «КЕ: N→≤N» + доп-поле; 24 размер; 25 контроль номеров).
Docs: гайд §6.1 (условие печати + локация).

ЖИВЫЕ ДУБЛИ инв. номеров (ОС2000000_01 #29/#30, ОС93-00177
#34/#1145) — всё ещё НЕ разобраны юзером; alembic unique-индекс
отложен (см. секцию про контроль номеров). JWT-фича незавершена
(контекст в ранних секциях).

## Session Handoff — 2026-11-16: Контроль инвентарных номеров — таблица + запрет дублей — ВЫПОЛНЕНО (`0e2bfd5`)

Backend: ci.py _check_inv_unique (create/patch КЕ; эффективный номер
inv→inv_no→inventory_no; 422 «уже выдан (КЕ #N)»; свой номер при patch
— ок) + admin.py GET /api/admin/inventory/issued (q, only_duplicates,
Page; дубликаты по ЭФФЕКТИВНОМУ значению — кросс-ключевые пары видны;
полный проход ≤5000 + slice; NULL/'' отфильтровываются самим SQL
`astext != ''`). Frontend: pages/admin/InventoryIssued.jsx (+роут
/admin/inventory в App.jsx и меню «Инвентарные №» в AppLayout —
чужой WIP, коммит стейдж-трюком). ПРЯМОЙ antd Table запрещён eslint'ом
(no-restricted-imports) — использовать components/DataTable.jsx.

ЖИВЫЕ ДАННЫЕ: 2 исторических дубликата (ОС2000000_01 #29/#30,
ОС93-00177 #34/#1145 — видны в issued?only_duplicates). ALEMBIC
unique-индекс на COALESCE(attributes->'inv','inv_no','inventory_no')
ЗАПЛАНИРОВАН, НЕ НАПИСАН: сначала юзер разбирает дубли (кто из пары
держит номер), иначе миграция упадёт. После разбора: migration
op.create_index с текстовым выражением COALESCE + не забыть модели
(models.py CI __table_args__) — и учесть транзакционные гонки
генератора (сейчас защиты: used-set + guard 422).

Smoke 25: PATCH чужого номера → 422; q → Всего:2; «Только дубликаты»
→ пусто. ГАТЧ: при total=0 antd прячет пагинацию — «Всего: 0» не
появится, ассерт по числу строк tr.ant-table-row. InputNumber/.search
инпут: value через native setter + Event('input').

Гейты: pytest 296, vitest 24, eslint 0, build; admin+viewer smoke ALL
PASSED; deploy backend restart + frontend recreate. Docs: гайд §7.1.

JWT-фича всё ещё незавершена (security.py/schemas.py/
routers/integration.py в working tree, patch_token_admin.py не
выполнен, main.py не монтирован) — контекст в ранних секциях HANDOFF.

## Session Handoff — 2026-11-16: Инвентарные номера — фильтр локации при генерации — ВЫПОЛНЕНО (`3c6a037`)

Backend: admin.py InventoryGenerateIn.location (≤128) → фильтр
кандидатов точным совпадением CI.attributes['locations'].astext /
legacy 'location' (семантика реестра _ci_conditions); сочетается с
type_code/name_contains; импорт or_ добавлен. Settings.jsx
(InventoryCard, ЧУЖОЙ WIP — коммит через hash-object стейдж: только
мои строки, рабочее дерево не тронуто): locMeta (GET /api/ci/meta →
locations), genLocation state, Select «Локация (все)»
(aria-label="Фильтр по локации КЕ"), в POST body location.

Тесты: test_inventory_generate_location_filter — ДЕФЫ locations/location
ЗАВОДЯТСЯ ЧЕРЕЗ POST /api/ci/types/{id}/attributes (валидатор КЕ
отклоняет неизвестные атрибуты — первая попытка упала 422 «Неизвестный
атрибут 'locations'»); паттерн из test_ci.py::test_ci_location_filter.
Smoke 13k расширен: ГАТЧИ — (1) patch-скрипт заменил ПЕРВОЕ вхождение
`for (const id of [idA, idB])` в 13h вместо 13k — откатил и правил с
контекстом; (2) суб-чек фильтра нужно держать ДО goto('/ci') — после
навигации `card` отсоединён (querySelector отрабатывает, но React на
detached-узел не реагирует → Popconfirm не открывается, timeout
без ясного следа в логе); (3) для select-типа дефа locations берём
значение из options.values[0] (валидация select), для строкового —
SMOKE-LOC-<ts>; комбинируем с фильтром имени → «Сгенерировано: 1»,
живые КЕ не затронуты.

Гейты: pytest 294, vitest 24, eslint 0, build; admin+viewer smoke
ALL PASSED; deploy backend restart + frontend recreate (была секунда
000 после recreate — health-starting, само прошло). Docs: §7 гайда.

JWT-фича по-прежнему НЕ завершена (security.py/schemas.py/
routers/integration.py в working tree; patch_token_admin.py не
выполнен; main.py не монтирован) — контекст в ранних секциях.

## Session Handoff — 2026-11-16: Этикетки КЕ — настройка размера (мм) — ВЫПОЛНЕНО (`53e8d0b`)

Размер этикетки: пресеты A4 (38×21/70×36/100×50/105×57) + «свой»
(ширина 30..120 мм, высота 15..90 мм) прямо на странице /labels;
мгновенная перегенерация: всё выводится чистой labelLayout({width_mm,
height_mm}) → QR px/мм, шрифты (клип 11..22/10..19), карточка
3.6 px/мм (min 240); печать — CSS-переменные листа (--label-w/h/qr в мм,
card px на экран). Хранение: integration_setting key 'labels'
{width_mm, height_mm} — app/labels.py (DEFAULT 70×36; по образцу qr.py)
+ admin.py GET/PUT /api/admin/integrations/labels (PUT admin-only,
аудит labels_size). Загрузка: useEffect один раз, пока пользователь
не выбрал сам (userChangedSize). «По умолчанию» → PUT; у зрителя 403 →
понятное сообщение, локальный размер остаётся.

ПОДВОДНЫЕ КАМНИ:
- jsdom не считает layout: rect всегда 0 — смок проверяет CSS-переменные
  листа (inline style) и width-атрибут SVG, НЕ getBoundingClientRect;
- antd InputNumber НЕ пробрасывает aria-label на внутренний input —
  смок ищет по id (#label-width-mm);
- clamp(x, a, b) сигнатура: второй параметр — массив [a, b];
- clampMm: null/undefined/'' → undefined (дефолт), прочее → клип к
  границе (9999 мм → 120), это осознанное поведение (тест закрепил).

Гейты: pytest 293, vitest 24 (6 labelSize), eslint 0, build;
admin+viewer smoke ALL PASSED (шаг 24: пресет 105×57 → карточка
252→378px, QR 75→101; свой 50 мм → сжатие; возврат 70×36; PUT не
трогается). Deploy: backend restart + frontend recreate.

ПРЕДЫДУЩИЙ КОНТЕКСТ (JWT-фича) — см. секцию ниже; она НЕ тронута и
остаётся незакоммиченной в working tree (schemas.py, security.py,
routers/integration.py). Коммитился только admin.py — до этого он был
чист (в JWT-работе правок admin.py ещё НЕТ, patch_token_admin.py так и
не выполнен). ВАЖНО: admin.py коммит 53e8d0b содержит ТОЛЬКО labels-блок.

## Session Handoff — 2026-11-05: ИНЦИДЕНТ — БД в crash-loop → API 500 — УСТРАНЁН (утром 05.11)

### Симптомы
- Все API-запросы → 500, `healthz` → 503 (backend unhealthy). Логи backend:
  ровно один traceback-вид: `psycopg.OperationalError ... FATAL: the
  database system is in recovery mode` — НИКАКОГО кода приложений.

### Причина (цепочка)
1. Раздел **/var (sda5, 8.1 ГБ) забит на 100%** (`df`: 0 доступно).
   Потребители (`du`): `cmdb_prometheus_data` **2.4 ГБ** (sidecar из
   `docker-compose.monitoring.yml`, `--storage.tsdb.retention.time=30d`,
   копит с 13.10), образы 4.2 ГБ, build-cache 0.9 ГБ. `cmdb_pgdata` — 128 МБ.
2. Postgres завершал crash-recovery (redo done), но финальный
   end-of-recovery checkpoint не мог записать
   `pg_logical/replorigin_checkpoint.tmp` → `PANIC: No space left on
   device` → переинициализация → «recovery in progress» → снова PANIC.
   Crash-loop ~5 Гц (RestartCount 15).
3. Первый такой PANIC был ЕЩЁ 2026-10-14 04:21 — тогда место
   освободилось; за 3 недели прометей дорос — PANIC повторился
   2026-11-05 05:12 UTC, с тех пор БД не поднималась.

### Лечение (выполнено, правило STRICT — 1 docker-команда/сообщение)
1. `docker system prune -f` → освободил **110 МБ** (build-cache; образы
   оказались pinned). Для checkpoint хватила пары МБ.
2. `docker compose restart db` → логи: `checkpoint complete ... database
   system is ready to accept connections` — recovery финишировал ЧИСТО
   (БД была переведена в clean shutdown при рестарте).
3. Проверка: `healthz` → 200; `POST /api/auth/login` + `GET /api/ci/types`
   через nginx → 200. Инцидент закрыт.

### Профилактика — ВЫПОЛНЕНА (сразу после восстановления БД)
- `docker-compose.monitoring.yml`: прометею заданы ДВА лимита —
  `--storage.tsdb.retention.time=14d` И `--storage.tsdb.retention.size=1024MB`
  (комментарий в файле объясняет связь с инцидентом). Контейнер
  пересоздан: `docker compose -f docker-compose.yml -f
  docker-compose.monitoring.yml up -d prometheus` — старт чистый
  («Successfully repaired WAL» → «Server is ready»), size-лимит уже
  высвободил место: /var **100% → 69% (2.5G доступно)**.
- Финальная сверка: healthz 200, prometheus /-/ready 200, grafana
  health 200, frontend 200.
- ИДЕЯ НА БУДУЩЕЕ (не сделано): алерт в grafana/уведомления на
  свободное место sda5 (<15% = тревога).

### Состояние JWT-фичи (не пострадала, всё в working tree, БЕЗ коммита)
- `security.py`: `issue_integration_token(name, ttl) -> (token, sha256,
  iat, exp)`, `token_sha256()` — ГОТОВО (компилируется);
- `schemas.py`: `IntegrationCITokenCreate/Out/Issued`, `IntegrationCIOut`
  (id/name/type/status/managed_by/inv/location/ip) — ГОТОВО;
- `app/routers/integration.py` (НОВЫЙ): роутер `/api/integration/cis` +
  зависимость `integration_token` (bearer → decode_token → sub=«integration»
  → sha256 совпадает с `integration_setting["ci_list"].sha`) — ГОТОВО,
  db первым параметром, py_compile OK;
- НЕ СДЕЛАНО: `patch_token_admin.py` (в /tmp/opencode — версия с ошибками:
  фейковый хелпер `issue_integration_token_from_security`, пути
  `/integrationstoken` вместо `/integration-token`) — ПЕРЕПИСАТЬ и
  выполнить (вставка GET/POST/DELETE `/api/admin/integration-token` в
  `admin.py` перед якорем `# QR-коды: какие поля КЕ кодируются`; импорт
  `issue_integration_token` из app.security; datetime/timezone уже в
  imports); монтирование `integration.router` в `main.py` БЕЗ
  require_auth (до auth.router); pytest `test_integration_cis.py`;
  Settings.jsx карточка токена (вкладка «Интеграции»); smoke шаг 24;
  гейты (pytest/vite/eslint/vitest/smoke admin+viewer/deploy); docs
  `guide_integration_cis.md`; PUSH по слову «push» (накоплено 5+ коммитов).

## Session Handoff — 2026‑10‑14: UI Раунд 2, этап R4 — «a11y, тема, формы, мобильность» — ВЫПОЛНЕН

**Goal.** Этап R4 (R4‑1…R4‑8 = старый P3 + находки A/T): клавиатурная
доступность и семантика, доступные имена, CSS-токены с тёмной темой,
формы без потери ввода, русские метки, reduced-motion, мобильность,
единый источник UI-справочников фронт↔бэк.

**Что сделано (по задачам):**
- **R4‑1 клавиатура/семантика:** новый `utils/a11y.js` — `activatable()`
  (role+tabIndex+aria-label+Enter/Space), применён: строки CIList/ItAssets
  (клик-в-строку теперь достижим Tab; колонка имени и раньше была `<Link>`),
  Employees (были `Typography.Link` без href — недостижимы), заголовок группы
  `GroupedTable` (role=button+aria-expanded, Enter сворачивает), узел
  топологии `CiNode` (role=link + `data.onOpen`→navigate), триггер меню
  пользователя в `AppLayout` — `<Space cursor:pointer>` → `<Button aria-label="Меню пользователя">`
  (выход из портала был недоступен с клавиатуры ВООБЩЕ — A1). `GlobalSearch`:
  список — `role=listbox`+id, варианты — `role=option`, у input —
  `aria-activedescendant`/`aria-controls`/`aria-expanded`, счётчик —
  `role=status aria-live`. Фокус-ловушка в модалках — штатная (rc-dialog).
- **R4‑2 доступные имена:** `title`+`aria-label` на всех иконках-кнопках
  (Users/CITypes/Licenses/Settings/CICard/ItAssets-дрозер) и `Switch`
  (Dashboard авто, ItAssets группировка). Smoke-страж `assertNamedButtons`:
  0 иконок-безымянников на 7 экранах (исключения — служебные контролы antd:
  сортер колонки, prev/next пагинации, ✕, tabs-«ещё», react-flow controls).
- **R4‑3 токены/тема:** `index.css` — `:root`/`[data-theme=dark]` переменные
  (page/panel/border/text/active/hit/focus/graph-h); хардкод-hex из стилей
  оболочки заменён на var() (печатный акт — сознательно белая бумага);
  скелетоны/шапка/контент/результаты поиска переведены с inline-стилей на
  классы. `ConfigProvider` переехал из `main.jsx` в `App.jsx` (locale+theme
  в одном месте): `darkAlgorithm/defaultAlgorithm` + `ThemeContext`
  (`theme.jsx`), переключатель в шапке (aria-pressed), персист —
  localStorage `cmdb_theme` + `documentElement.dataset.theme`.
- **R4‑4 формы:** хук `useDirtyClose(form)` — закрытие заполненной формы
  спрашивает «Закрыть без сохранения?» (Продолжить ввод/Закрыть), повешен на
  onCancel 8 модалок (CIFormModal, Users, Employees, ItAssets, Licenses×2,
  CITypes×2). Email — `type=email`+правило (Users), Zabbix URL — `type=url`
  + `{type:'url'}` (AD `ldaps://` не проверяем — не http-URL).
  `default_type_code` — Select из `/api/ci/types` (был свободный текст).
  `managed_by` — SearchSelect `free` (новый режим = AutoComplete: подсказки
  ФИО с сервера + ручной ввод сохранён; значение = ФИО, бэк привязывает КЕ
  по точному совпадению). Атрибуты `date` → DatePicker (в форме dayjs,
  в транспорт `YYYY-MM-DD`), `json` → TextArea с валидатором + объект на
  сервер; бэк валидирует оба (`_validate_attributes`) и whitelist типов
  полей теперь из `FIELD_TYPE_LABELS` (он же отдаётся фронту).
- **R4‑5 локализация:** `SEVERITY_META` — русские метки (Катастрофа/Высокая/
  Средняя/Предупреждение/Информация); `SYNC_STATUS_LABELS` — колонка статуса
  журнала запусков (раньше сырой `success`); kind уведомлений → `KIND_LABELS`;
  `JSON.stringify(result)` в Alert → `fmtSyncResult` («обработано N, создано
  N… + ошибок N»). Формат дат — единственные `lib/format` (ESLint-страж с R1).
- **R4‑6 motion/fullscreen:** `prefers-reduced-motion` → transition/animation
  off для `.ci-node`/react-flow + `fitView({duration:0})` (`prefersReducedMotion()`);
  отказ фуллскрина — явный `message.error` (был молчаливый catch) +
  `aria-pressed`; глобальные `:focus-visible` стили (U13).
- **R4‑7 мобильность:** логин — класс `login-card` `min(380px, 100vw−24px)`;
  `.app-content` margin 24→8 и `.app-header` padding→8 на ≤576px; высота
  графа — `--cmdb-graph-h` (моб. 150px). Таблицы уже с `scroll.x`.
- **R4‑8 единый источник справочников:** бэк — `GET /api/ci/meta`
  (`UIMetaOut` в schemas.py): graph-типы с **именами из CIType.name (БД)** +
  цвета `GRAPH_TYPE_COLORS`, `EDGE_TYPE_META`, `FIELD_TYPE_LABELS`
  (constants в `ci.py`). Фронт: Topology (легенда, фильтр, раскладка узлов)
  и CITypes (тип поля) читают meta; словари `status.js`/локальные — фолбак до
  ответа. Контракт-тест: переименование типа через PATCH → meta сразу отдаёт
  новое имя (правки фронта нет). **+2 теста → pytest 226 passed.**

**Поймано по пути (урок harness'а, не продукта):** antd Modal — портал в
`body`, `text()` (читает `#root`) модалку не видит → ждать `doc.body.textContent`;
leave-анимация `modal.confirm` в jsdom не завершается → проверяем ФАКТ
появления подтверждения и состав кнопок, а не исчезновение; ESC rc-dialog
требует `keyCode=27` (jsdom его не ставит) → жмём ✕ (тот же onCancel);
TTI-ассер топологии шумит при холодном compile чанка → добавлен warmup-визит
до замера; **правку одного файла несколькими параллельными python-скриптами
губительна** (ui_smoke был изодран competing edits — восстановлен из HEAD и
перепримён ОДНИМ финальным проходом; последовательность > параллельность для
edit одного файла).

**Проверки (все зелёные):** pytest 226 (+2 contract: meta single-source,
date/json validation), lint 0, vitest 14, `npm run build` — входной чанк
112.6 КБ gzip (без предупреждений), `UI_VIEWER=1` и admin `npm run smoke` —
ALL PASSED (новые шаги 13a…13g: accessible-name скан, Enter-группы, триггер
меню, тема, meta-легенда + aria узла, русские статусы, guard формы).
Задеплоено: backend restart (meta+валидация), frontend image rebuild.
**Не автоматизировано честно:** Lighthouse a11y ≥90 и «360px без
гориз.скролла» — нет Chrome в окружении; смычка проверена CSS/семантикой и
smoke-клавиатурой, визуальный аудит — руками в браузере.

**Round 2 — закрыт полностью (R0…R4), запушено в origin 2026‑10‑14** (`d64a149..97f5885`;
workflow-коммит `2243338` прошёл — текущий PAT уже со `workflow`-scope).

---

## Session Handoff — 2026‑10‑20: Правка — инвентарный № = атрибут `inv`, `inventory_no` выводится — ВЫПОЛНЕНО (`c82eb89`)

Живые данные: инвентарный номер КЕ хранится в атрибуте **`inv`** (def есть у 8
реальных типов; у software/license/business_service его нет — генератор создаст
сам). Ключ `inventory_no` — артефакт нашего генератора (автосозданный def у
workstation + пустое значение на одном КЕ), из UI выведен.

Что переключено на `inv` (единая цепочка чтения `inv → inv_no → inventory_no`):
- CIList: колонка «Инвентарный №» + colKey/COL_META (localStorage-скрытие
  старой колонки сбросится — не страшно);
- генерация (admin.py): запись номера, авто-def, аудит field_name, `_inv_of`
  (кандидаты/пропуск занятых);
- поиск q (ci.py) теперь ищет и по inv; акт и ведомость (employees.py);
- QR: DEFAULT_QR_FIELDS (backend + фронт-зеркало qrFields.js) — inv; в
  CI_QR_ATTR_LABELS оставлены подписи legacy-ключей (спасают старые настройки);
  CICard stdQr: inv (пусто → ID КЕ, как исторически);
  response-поле `assigned[].inventory_no` НЕ переименовано — это «выданный
  номер», не атрибут (InventoryCard/smoke его читают).

Одноразовая чистка dev-БД (psql, вне git): DELETE def workstation.inventory_no;
UPDATE ci SET attributes = attributes - 'inventory_no' (workstation); в
сохранённой настройке `qr` замена элемента fields inventory_no→inv
(с сохранением порядка, WITH ORDINALITY).

**Проверено**: pytest exit=0 (весь набор), vitest 14, lint 0, build; admin
(13k/13l на новом ключе) + viewer smoke ALL PASSED; задеплоено.

## Session Handoff — 2026‑10‑29: Этикетки КЕ — массовая печать с QR — ВЫПОЛНЕНО (`5d8a6d2`)

Фронт-only (KISS, бэкенд/миграции не тронуты). Страница /labels
(Labels.jsx + labels.css + lib/qrPayload.js + vitest qrPayload.test.js):
условие = тип КЕ; выборка GET /api/ci?type=&page_size=500&sort=name
(PageSizeParam le=500, при total>500 — Alert); доп. поля = чекбоксы
атрибутов типа (defs УЖЕ ВНУТРИ GET /api/ci/types — CITypeDetail;
отдельного GET /types/{id} НЕТ — 405, первый вариант Labels брал на
несуществующий endpoint, smoke 23 прожил на graceful-degrade — исправлено);
QR = конвенция IdentityQr («Подпись: значение», пустые отброшены,
в конце «Сформирован: штамп партии»), base Имя/ID/инв.№
(inv→inv_no→inventory_no→id fallback). Печать: window.print() +
@media print в labels.css (index.css — чужой WIP, не тронут):
body{visibility:hidden}, .label-sheet visible, .no-print hidden,
break-inside avoid. Штамп партии: useMemo deps [cis.data, fields,
typeCode] с eslint-disable-next-line (осознанная пере-генерация).

Smoke шаг 23 (админ-ветка): tmp-КЕ workstation + первый string-деф →
пикер типа → этикетка (svg + «ID КЕ») → чекбокс поля → значение;
finally DELETE. NOTE: Label page доступна viewer'у (read-only).

ПОПУТНЫЙ СМОК-ФИКС (шаг 16, падал от живых данных): выбирался ПЕРВЫЙ
МФУ m2040dn (#454), а юзер поставил живые TK-1170 №1/№2 в слоты mono
#454/#455 → «занят»-опции отфильтровались → timeout. Фикс: busy-набор
(status=in_use), выбирать m2040dn СО СВОБОДНЫМ слотом mono.

## Session Handoff — 2026‑10‑29: Картриджи — глобальный фильтр «Модель МФУ» — ВЫПОЛНЕНО (`098f891`)

GET /api/cartridges (+ /export) — параметр mfp_model_id: фильтр по
матрице совместимости (cart_compat) — видны единицы ВСЕХ моделей
картриджей, совместимых с выбранным каноном МФУ, включая складские
(семантика «что подойдёт к этому МФУ», зеркалит фильтр в форме
оприходования). Серверный (пагинация серверная), export наследует
(R2-4). Несуществующий канон → total=0, не 500.

UI: вкладка «Единицы» — Select «Модель МФУ» в тулбаре (опции из
meta.mfu_models — без нового запроса), ключ mfp_model в query-state
(URL делимый), сброс page=1.

Smoke шаг 22 (админ-ветка): tmp-канон + совместимая/несовместимая
модели + единицы; mousedown на .ant-select-selector → опция в
dropdown → click; совместимая видна, несовместимая нет; finally чистит
единицы→compat(PUT [])→модели→канон (порядок важен, иначе 409).
Тест test_mfp_model_global_filter (test_cartidges.py).

Миграция не нужна — модель данных не менялась. Все файлы фичи свои
(чужой WIP не затронут, стейдж-трюки не потребовались). docs:
guide_cartridges.md §5 — описание фильтров реестра.

## Session Handoff — 2026‑10‑28: Отчёт «Ремонты» (КЕ в ремонте) — ВЫПОЛНЕНО (`69e1e89`)

GET /api/ci/report/repairs (+format=csv): строки КЕ со статусом repair;
дата входа — ПОСЛЕДНЯЯ смена status→repair из audit_log (field_name=status,
new_value=repair), fallback updated_at если создана сразу в ремонте;
комментарий=CI.description; локация из attrs locations/location. Дата
возврата — отдельный столбец CI.repair_returned_at (миграция d5b8e1f3a7c2),
НЕ атрибут: редактор карточки шлёт весь attributes-словарь → неизвестный
ключ упал бы на _validate_attributes(422) или стёр бы дату. POST
/api/ci/{id}/repair-return: admin/engineer, 422 вне статуса repair.
UI: страница /repairs (Repairs.jsx) + меню «Ремонты» (ToolOutlined); колонки,
кнопка «Отметить возврат» (модал DatePicker), Экспорт CSV; viewer читает.
App.jsx/AppLayout.jsx — ЧИСТЫЙ СТЕЙДЖ (HEAD+мои строки через hash-object,
чужой WIP остался ` M` в worktree) — стандартный приём для смешанных файлов.
Smoke шаг 21 (tmp-КЕ in→repair→отчёт→модал→дата через API→рендер, tmp
DELETE в finally). DatePicker в smoke не трогаем (jsdom капризен) — дату
ставим API, проверяем только открытие модалки и рендер значения.

Dev-факт: 3 КЕ в статусе repair (реальные данные пользователя) — отчёт
сразу показывает их; log «mfp_model does not exist» в backend-логах —
устаревший (2026‑10‑27, до картридж-миграции), не регрессия.

## Session Handoff — 2026‑10‑28: Картриджи, UX-правки по запросу — ВЫПОЛНЕНО (`8c8c154`)

(1) Инв. № и SN убраны из всего UI картриджей (колонка реестра, drawer,
форма оприходования/POST-тело) — данные остались в БД и CSV, API/схемы
не менялись. (2) В форме оприходования — необязательный Select
«Совместимость с МФУ»: список моделей картриджей сужается до совместимых
(использует CartModelOut.mfp_models, который уже приходил в
/api/cart-models — бэкенд не тронут); каноны из meta.mfu_models.
Урок: клики по antd-кнопкам в jsdom — только dispatchEvent(
MouseEvent(bubbles)) + проверка портала через doc.body.textContent
(.click() и root()-поиск не работают — повторение R4-4).

## Session Handoff — 2026‑10‑28: Картриджи, Этап 2 (отчёты) — ВЫПОЛНЕНО (`e962c3b`)

GET /api/cartridges/report/stock (GROUP BY модель×статус одним запросом,
запас склада в страницах, средний расход % живых единиц — семантика
K-4) и /report/movements?from=&to= (cartridge_event, aware-UTC границы,
from>to → 422); оба умеют format=csv (контракт csvx: make_rows(page,
page_size) — вернуть [] на page>1). Роуты ДО /{cartridge_id}.

UI: Tabs в реестре «Единицы | Остатки | Движение», у табов свои
тулбары/CVS, «Расход ресурса, %» красит порогами 80/95; тестовый файл
test_cart_reports.py (4 теста). Уроки: (1) csvx-контракт — ленивые
make_rows c двумя аргументами, не генератор; (2) BOM первой строки CSV;
(3) fixtures в тестфайлах объявляются @pytest.fixture() над ctx;
(4) heredoc-патчи со вложенными тройными кавычками падают на парсинге
— патч-скрипты через /tmp/opencode/*.py + write-инструмент.

Этап 3 (стратегическое) — НЕ ВЫПОЛНЕН, зависит от решения
пользователя: C1 заявка-из-рекомендаций, C2 цена закупа (unit_price →
TCO в отчёте остатков), C3 QR/сканер. Пороги dashboard (≥80% в
рекомендации) — backlog B3.

Гейты: pytest exit=0, vitest 14, lint 0, build; admin+viewer smoke ALL
PASSED; задеплоено. Push — по запросу.

## Session Handoff — 2026‑10‑28: Картриджи, UX Этап 1 (юазбилити) — ВЫПОЛНЕНО (`e3d067a`)

Проведён юзабилити-аудит домена (4 сценария: закупка/установка/мониторинг/
отчёт). Этап 1 закрыт: (1) фильтр «Модель» в реестре — серверный
cart_model_id уже был, UI-Select на уже грузящемся списке моделей,
showSearch обязателен (rc-virtual-list trap из шага 17); (2) авто-локация
при install — наследование площадок КЕ (attr locations/location), при МФУ
без площадки пользовательское значение не затирается — колонка «Локация»
у единицы в работе теперь отражает физику (решает кейс «Хохлова С.В.»);
(3) пороги «Расхода»: ≥80% оранжевый / ≥95% красный; (4) лейблы поля
сведены к «Локация» (в CSV тоже). Тест test_install_autolocates_from_mfp.

ЗАПЛАНИРОВАНО ДАЛЬШЕ (по согласованию с пользователем):
- Этап 2 — отчёты: GET /api/cartridges/report/stock (GROUP BY модель×статус)
  + report/movements?from=&to= (картридж_event за период), табы реестра
  «Единицы | Остатки | Движение», CSV обеих форм, кнопки на dashboard.
- Этап 3 — стратегические: C1 «заявка из рекомендаций» (draft ЗК из
  cg.recommended), C2 цена закупа (cart_model.unit_price → цена запаса/
  TCO в отчёте остатков), C3 QR/сканер inv_no.
Открытый вопрос юзабилити (не вошёл): сортировка по «Расход» требует
JOIN-а по снятым счётчикам — отложено намеренно.

Гейты: pytest exit=0, vitest 14, lint 0, build; admin+viewer smoke ALL
PASSED; задеплоено. Push — по запросу.

## Session Handoff — 2026‑10‑28: Фича — локация в реестре картриджей — ВЫПОЛНЕНО (`b779027`)

Колонка/фильтр «Локация» в /cartridges: backend — meta.locations (distinct
локаций реестра UNION площадок КЕ из ci-атрибутов locations/location, паттерн
глобального фильтра КЕ), фильтр list/export был (ilike) — подключён к UI через
useQueryState; фронт — Select с showSearch/allowClear после поиска, колонка
(локация раньше ютилась fallback'ом в «МФУ»), экспорт наследует фильтр.
Тест test_location_filter_and_meta (meta/точный/подстрока/экспорт).

Вскрытый назревающий trap шага 17 smoke: каталог моделей в dev вырос 18+ —
rc-virtual-list НЕ рендерит опции вне вьюпорта dropdown'а, «opt по тексту»
больше не детерминирован при длинном списке. Паттерн: перед waitFor опции
ввести filter-текст в search-input селекта (showSearch+optionFilterProp=label)
+ retry mousedown. Тот же рискlatent в пикере МФУ шага 16 (13 КЕ) — пока
проходит, чинить по факту падения.
Также: DataTable до прихода данных рендерит Skeleton (без th) — проверки
заголовков ждать waitFor'ом, не синхронно.

Dev-данные пользователя: единицы CS-TK8335K №1..№5, локации «Карснодар»
(опечатка!), «МТО», «Хохлова С.В.» — теперь всё видно в колонке/фильтре;
опечатку пользователь правит сам (патч/редактор). Гейты: pytest exit=0,
vitest 14, lint 0, build; admin+viewer smoke ALL PASSED; задеплоено.
Push — по запросу.

## Session Handoff — 2026‑10‑28: Этап B аудита (M-1…M-6) — ВЫПОЛНЕНО (`781b367`)

- M-1: sync_pages пишет через jsonb_set (SQL) по свежей строке — параллельная
  правка других атрибутов КЕ во время джоба больше не теряется (lost update
  stale-dict после сетевых item.get). Тест M-1 — хук внутри item.get,
  правящий note отдельной сессией: jsonb сохраняет оба ключа.
- M-2: transition слот-конфликт = строго IntegrityError->409 (был except-всё:
  пропаж БД притворялся «слот занят»).
- M-3: create/patch inv_no — IntegrityError->409 (unique-гонка).
- M-4: cart_models — IntegrityError->409: create канона (двойное заведение),
  put_compat (FK mfp удалён параллельно), delete mfp/cart_model (связь/единица
  появились в окне гонки).
- M-5: CartModels.jsx — «Подсказывать по серии» только isAdmin (эндпоинт
  ADMIN-only; инженер ловил 403).
- M-6: N+1: список картриджей — _mfp_canon_map (2 запроса на страницу вместо
  до 2×N); ci/{id}/cartridges — один канон; список заявок — GROUP BY единиц.
  NOTE: CartModel.mfp_models уже selectin (в models.py менять нечего — первая
  попытка правки умерла на assert и ничего не записала).

Тесты: tests/test_stage_b.py (4 шт, barrier-потоки). Гейты: полный pytest
exit=0, vitest 14, lint 0, build; admin+viewer smoke ALL PASSED; задеплоено.
Коммиты аудита: `1465f8c` (A: K-1…K-5) + `781b367` (B: M-1…M-6) + docs.
Push — по запросу (впереди origin: 6 коммитов на момент этой записи).

Этап C (не начат, вне кода): R-1 сверить пользователю TK8335×4↔3253ci по
каталогу Kyocera; R-2 включить сбор страниц (B4). Из кода наблюдений не осталось.

## Session Handoff — 2026‑10‑28: Аудит + Этап A (5 критичных целостности картриджей) — ВЫПОЛНЕНО (`1465f8c`)

Отчёт аудита: K-1…K-5 (критично), M-1…M-6 (среднее), R-1…R-3 (данные/оператор).
Все K воспроизведены пробами в тест-БД (пробы удалены; суть закреплена
регрессами tests/test_stage_a.py).

- K-1: delete_ci 409-гейт по IN_USE-картриджам (FK SET NULL молча ломал
  автомат: «в работе» без МФУ, слот невидим partial-индексу, счётчик потерян).
- K-2: _next_number под pg_advisory_xact_lock(7374303) + IntegrityError->409;
  доп. гейт delete_cart_model по позициям заявок (тот же класс FK-500).
- K-3: приёмка/переход — SELECT FOR UPDATE родителя (двойная приёмка ранее
  создавала qty×2 единиц при received_qty=qty).
- K-4: used_pages=None без снапшота установки (было base=0 → пожизненный
  пробег устройства → ложные рекомендации «исчерпан 500%» в дашборде).
- K-5: DISCARDED больше не обнуляет installed_counter (история расхода жива).

Регресс-тесты K-2/K-3 — честные barrier-потоки: TestClient session-scoped и
каждый запрос берёт свой SessionLocal из реального пула → параллельные
транзакции на cmdb_test (потоковые тесты гонок тут возможны и дешевы).
Гейты: полный pytest exit=0, admin+viewer smoke ALL PASSED, backend перезапущен.

**Этап B (по отчёту, не начат):** M-1 sync_pages jsonb_set-мерж (lost update
при параллельной правке КЕ во время длинного джоба), M-2 узкий IntegrityError
в transition вместо except-всё->409, M-3 inv_no IntegrityError->409,
M-4 compat/model FK-gonki, M-5 кнопка «Подсказать по серии» только isAdmin
(f endpoint ADMIN-only, инженер ловит 403), M-6 N+1 в list_requests/_out.

**Операторское (для пользователя):** R-1 сверить TK8335×4↔3253ci по каталогу
Kyocera (TK-83xx обычно для старших 80xxci); R-2 включить сбор страниц
(B4), иначе расход/рекомендации пусты и все ранние установки останутся без
снапшота; после включения — K-4 честно покажет «нет счётчика» вместо мусора.

## Session Handoff — 2026‑10‑27: Правка — совместимость картриджей больше не тупик — ВЫПОЛНЕНО (`c93923a`)

Жалоба пользователя: «невозможно сопоставить совместимость картриджей с МФУ».
Диагноз по dev-БД: картриджные модели пользователя TK8335C/K/M/Y созданы, но
cart_compat = 0; нужного канона модели МФУ (серия 8335) в реестре нет, а
создать его можно было только вручную на соседней вкладке — внутри drawer-редактора
матрицы это выглядело безвыходным (в селекте нет нужной позиции).

Исправлено (CartModels.jsx): drawer совместимости получил инлайн-создание
канона (поле + «Завести» → POST /api/mfp-models, канон выводит бэкенд, новый
id сразу добавляется в выбранную матрицу, mfpList обновляется через refreshAll);
колонка «Совместимость» кликабельна (открывает drawer); кнопка действия —
LinkOutlined + tooltip вместо невнятного DisconnectOutlined.
Smoke: шаг 20 — сквозной цикл кликами (тег колонки → drawer → инлайн-канон →
сохранение → «1 мод. МФУ»), finally чистит tmp-модель и tmp-канон (порядок:
снять compat ДО DELETE модели — 409-guard).
Гейты: backend не менялся; build, lint 0, vitest 14, admin+viewer ALL PASSED.
Push не выполнялся (не просили): main на 1 коммит впереди origin (c93923a).

## Session Handoff — 2026‑10‑27: B5 домена картриджей — витрина статусов, инв. номера, CSV, поиск — ВЫПОЛНЕНО (`adab826`)

Домен картриджей (B1–B5) завершён целиком.

**Бэкенд.** `app/cartlifecycle.py` — настройка `cart_lifecycle` (паттерн
lifecycle.py, отдельный ключ: сохранение этапов КЕ не затирает картриджные и
наоборот; hex проходит сквозняком — ради ColorPicker в переиспользованном
редакторе). `inventory.py` — отдельная лента `cart_inventory` (свой template +
last_seq, КЕ-номера и картриджные не конфликтуют значениями). admin:
GET/PUT /integrations/cart-lifecycle (PUT ADMIN; clean_stages требует ПОЛНЫЙ
набор из 4 статусов — неизвестный/пустой/неполный 422), GET/preview/PUT
/integrations/cart-inventory, POST /cart-inventory/generate (ADMIN;
dry_run ничего не фиксирует через db.rollback(), боевая выдача: inv_no только
пустым, занятые значения пропускаются, счётчик продолжается, model_contains).
cartridges: meta.statuses строится из витрины (подписи/цвета/enabled сразу
видны во всех потребителях), GET /api/cartridges/export — серверный CSV
(BOM+';', фильтры/сортировка как у списка, метки из витрины, OWASP-escape).
Миграций нет: inv_no существовал с B1.

**Фронт.** lifecycle.js: bootstrap тянет ОБЕ настройки (Promise.all;
cart-lifecycle со resilient .catch(null)) и мутирует CART_STATUS_META — одна
витрина на реестр/модалку/карточку/дашборд/GlobalSearch. Settings→Система:
CartLifecycleCard (LifecycleSection переиспользован 1-й секцией; «не
сохранено»-снимок как у LifecycleCard) и CartInventoryCard (шаблон +
live-preview 350 мс + «Предпросмотр выдачи» (dry_run) + Popconfirm-выдача +
Alert-результат). Cartridges.jsx: «Экспорт CSV» всем ролям (downloadCsv →
a[download]), useLifecycle()-подписка, скрытые витриной статусы исключены из
целей перевода (реестр/фильтры остаются полными — CI-прецедент).
GlobalSearch: 4-я сущность «Картриджи» (KIND_ORDER/KIND_LABELS/toItem —
путь /cartridges?q=имя; серверный q уже покрывал inv_no).

**Уроки:**
- Глобальная витрина-мутация общего модуля-загрузчика (lifecycle.js) — самый
  дешёвый способ приковать серверные подписи к ВСЕМ потребителям сразу:
  ни один компонент не правится кроме подписки на событие.
- eslint НЕ поднимает no-undef для пропущенного импорта иконки в этом
  конфиге — vite build тоже компилирует. SearchOutlined «улетел» бы только
  в рантайме. Проверка: grep импортов на КАЖДЫЙ новый символ из чужих
  библиотек (или `npx eslint --rule no-undef`).
- Smoke 9c-паттерн экспорта (smokeReqs.length=0 → клик → a[download] →
  префикс имени файла) переиспользован за 5 строк; saveCsv чистит <a>
  через 1 c — stale-ссылка из более раннего шага не врёт (имя проверяется).

**Проверено**: pytest exit=0 (весь набор, +6 тестов), vitest 14, lint 0,
build; admin smoke ALL PASSED (шаг 19: карточки + dry-run + экспорт),
viewer ALL PASSED; dev-БД чистая после смоков (cartridge/purchase_request=0,
cart_lifecycle/cart_inventory настроек нет — дефолты). Деплой: backend
restart, frontend пересобран.

**Внедрение в prod (памятка пользователю):** заполнить каталог cart_model +
совместимость (/cart-models), включить счётчик страниц (B4), при необходимости
настроить подписи статусов и шаблон номеров (карточки на вкладке «Система»).

## Session Handoff — 2026‑10‑27: B4 домена картриджей — счётчик страниц (Zabbix) + дашборд — ВЫПОЛНЕНО (`31eea60`)

**Бэкенд.** Новый джоб `app/integrations/cartpages.py`: `sync_pages(db, client=None)`
по каждому mfu с `zabbix_host_id` тянет `client.item.get(hostids, search name)` —
выбор item: сначала exact (casefold) совпадение имени, иначе первая подстрока;
`lastvalue` → `CI.attributes.pages_total` + `pages_synced_at` (JSONB реассигн,
no-touch при неизменном значении). SyncRun kind=`cart_pages`, advisory-лок
7374202 (hosts 7374200/alarms 7374201 не трогаем), изоляция ошибок по хосту,
skipped без SyncRun если настройка выключена или Zabbix не настроен (url/token).
Настройка `integration_setting["cart_pages"]` = {enabled, item_name_pattern
(дефолт «Page count total»), interval_hours (1..168)} — GET (все)/PUT (ADMIN,
reload_scheduler)/POST `.../sync` (ADMIN). Scheduler: job `cart_pages` по
interval_hours, требует url/token Zabbix (свой переключатель, НЕ zabbix.enabled).
Dashboard GET `/api/dashboard` добавляет блок `cartridges`:
`by_status` (4 статуса), `requests` {draft, ordered}, `recommended` (дедуп
(model,mfp), лимит 12: (1) in_use с used = pages_total − installed_counter >=
90% ресурса модели; (2) PROBLEM-аварии с заголовком тонер/toner/картридж/расход
на mfu — если слот занят: та модель; если пуст: до 3 активных совместимых
моделей через канон `mfp_model` (normalize_model + aliases has_key) — трассировка
B1-справочников), `pages` {mfu_total, with_pages, sync_enabled}.

**Фронт.** Settings→Интеграции: карточка «Страницы печати (Zabbix)» (switch,
имя item, интервал, «Собрать сейчас» → success/skipped/error-сообщение).
Dashboard: плитка «Учёт картриджей» — чипы статусов-ссылки (/cartridges?status=),
чип заявок (/requests), «Рекомендуем докупить» (ссылки /requests?q=модель),
покрытие счётчика + метка «сбор выключен». CICard: строка счётчика страниц
в блоке `#ci-carts` (pages/pages_synced_at из attributes).

**Уроки (дороже кода):**
- antd `message` рендерится порталом ВНЕ `#root` — smoke-хелпер `text()`
  (обрезан по #root) его НЕ видит; тосты проверять ТОЛЬКО через
  `doc.body.textContent` (как 13h). Шаг 18 на этом ловил ложный таймаут.
- В smoke-шагах нельзя ссылаться на `nav15` из block-scope другого шага —
  локальный `const navNN` (nav18).
- Дисциплина «одна мутация на сообщение» снова нарушена — параллельные
  патч-скрипты двойным применением уделали scheduler.py (лечился
  `git checkout HEAD -- file` + одиночный чистый патч) и запускали два
  pytest/smoke одновременно (deadlock контейнеров, ложные проходы). Правило
  железное: патч файла, docker-действия, pytest, smoke — по ОДНОЙ команде
  за сообщение; повторные записи в тот же файл безопасны только если
  assert-якоря не совпали (так и отсеялись клоны Settings-патча).

**Проверено**: pytest 281 exit=0 (новые 6: skipped/updates/idempotent/RBAC/
trigger/дашборд-рекомендации; fakes.py: FakeZabbix._Items + fake_items),
vitest 14, lint 0, build; admin smoke ALL PASSED (шаг 18 + tile в дашборде),
viewer smoke ALL PASSED; dev: Zabbix настроен (url/token есть, enabled=false —
ручной сбор честно skipped, к Zabbix из smoke не ходили), 5/13 mfu с
zabbix_host_id, тонер-аварий 0. Деплой backend restart + frontend build/up.

**Следующий шаг**: B5 — статусы картриджей как карточка Settings (паттерн
lifecycle.py), CSV-экспорт картриджей, инвентарные номера cartridge
(inventory.py), cartridge в GlobalSearch. Напомнить пользователю: каталог
cart_model/compat в dev пуст — заполнить через /cart-models (ресурсы из
каталога Kyocera), тогда рекомендации на дашборде заработают по данным.

## Session Handoff — 2026‑10‑27: B3 домена картриджей — заявки на закупку — ВЫПОЛНЕНО (`e0de1f7`)

`/api/requests` (requests.py): CRUD + автомат DRAFT(«В закупку»)→ORDERED(«В
закупке»)→RECEIVED/CANCELLED; номер ЗК‑ГГГГ‑NNNN — счётчик в
integration_setting["purchase_counter"] (смена года = рестарт). Приёмка
`POST /{id}/receive {lines:[{item_id,qty}]}` — частичная: per‑line
received_qty, каждая единица приёмки = новый Cartridge in_stock «модель №N»
(N от ФАКТИЧЕСКОГО числа единиц модели) + purchase_request_id; полное покрытие
— автозакрытие RECEIVED. Cancel — ADMIN, только пока не было приёмки (409
иначе). Delete — draft/cancelled свободно; received — только когда все
созданные единицы удалены (защита трассировки). Frontend /requests: Segmented
статусов, редактор позиций (Select+InputNumber), модалка приёмки с
остатками/строкой, drawer с позициями и ссылками на склад; меню «Закупки
(картриджи)». Тесты +7, smoke 17/17v сквозные (tmp‑данные + hard‑cleanup в
finally).

**Два реальных бага найдены smoke'ами (важнее самого B3):**
1. useQueryState: сетевой setState базировался на `prev` из React Router —
   при двух быстрых setSt (снял ✕ фильтр → клик сегмента «Все») второй патч
   мерджелился с устаревшим prev и ВОЗВРАШАЛ снятый фильтр в URL. Исправлено:
   база — фактический window.location.search. Симптом в smoke: «Всего: 2/388»
   после снятия фильтра; в UI — «фильтр воскресает».
2. antd скрывает пагинацию на пустом списке: гейты waitFor по 'Всего:'
   нестабильны для viewer/пустых реестров — использовать уникальные элементы
   страницы (placeholder поиска + заголовок колонки). Так же requestId/number
   для cleanup брать из API‑дифа (id > before), а не из DOM.
3. (вспомнили) Параллельные smoke+rebuild в одном сообщении — взаимошум
   (R2‑4/5d «флейки» этой сессии были они). Правило: ОДИН инструмент с smoke
   или docker‑up на сообщение, всегда.

**Проверено**: pytest **269** (+7), vitest 14, lint 0, build; admin+viewer
smoke ALL PASSED. Задеплоено. Dev‑БД вычищена от leftover'ов прерванных
 прогонов (пустые заявки/TK‑SM модели удалены; canonical‑модели МФУ на месте).

B4 (ресурс/Zabbix‑job «Page count total», плитки дашборда, recommended‑заявки
по alarms) и B5 (статусы в Settings, CSV, инв.номера, GlobalSearch) —следующий шаг.

## Session Handoff — 2026‑10‑27: B2 домена картриджей — реестр, автомат, установка в МФУ — ВЫПОЛНЕНО (`d1971b2`)

`app/routers/cartridges.py` + `/api/cartridges` (list/detail/create/patch/
transition/delete/meta) и `/api/ci/{id}/cartridges`. Автомат
IN_STOCK<->IN_USE<->SERVICE->DISCARDED (терминальный) с жёсткими правилами:
установка только в mfu, канон модели обязан быть в реестре (canonical/alias,
иначе 422 с подсказкой про discover) И в матрице cart_compat; слот (mfp,color)
не занят (409 + partial-unique uq_cartridge_mfp_slot как страховка);
SERVICE->IN_STOCK = возврат (refill_count+1); каждое изменение — cartridge_event.
installed/last_removed_counter — снапшоты attributes.pages_total (для B4).

Frontend: страница /cartridges (Segmented статусов + поиск + модалки
оприходования/перевода с пикером МФУ и пометкой занятых слотов + drawer с
историей), блок #ci-carts в карточке МФУ, витрина src/cartStatuses.js,
меню «Картриджи»/«Модели картриджей».

**Harness-уроки B2 (дороже кода):**
- НЕ ЗАПУСКАТЬ ДВА SMOKE ПАРАЛЛЕЛЬНО — ни в каком виде, даже «быстрый viewer
  рядом с lint». Оба процесса пишут в одну dev-БД (tmp-КЕ/модели/QR-настройки),
  взаимно ломают waitFor-тоталы; три «мистических» падения (5b last=0,
  13h без результата, 16 Всего:388) были именно этим. Один прогон — одна команда.
- waitFor по ТЕКСТУ страницы, который есть и в меню («Картриджи», «Модели
  картриджей»), вакуумный после добавления пунктов в меню — гейты только по
  элементам страницы (.ant-tabs-tab, input[placeholder^=...]). Тот же класс,
  что GS-якорь 27.10.
- Кнопка, disabled до загрузки /meta: dispatchEvent('click') на disabled
  button в jsdom всё равно вызывает обработчик (модалка открылась с пустым
  allowed) — ждать !disabled в selector-fn waitFor.
- Клик по кнопке в строке таблицы: узел пересоздаётся ре-рендерами
  (meta/models подгружаются) — клик по отделившемуся узлу не доходит;
  паттерн «повторять клик пока модалка не появилась» (как шаг 6 со ссылками).
- Числовые тоталы в живой БД невалидны как константы: baseline берётся из
  API-замеров ДО действий (expLoc/expLocMfu/expMfu) или проверяется наличие
  своей строки/события, не «Всего: 1».
- Итог smoke-гейтов: 15v/16v гейт «нет aria-label Перевести статус», не
  text('В работу') — подписи фильтров попадают в body.

**Проверено**: pytest **255** (+8 test_cartidges.py), vitest 14, lint 0,
build; admin+viewer smoke ALL PASSED (шаги 15v/16/16v). Задеплоено.
tmp-данные шагов 15/16 вычищаются finally (проверено: cartridge=0).

## Session Handoff — 2026‑10‑27: B1 домена картриджей — справочники моделей/канон МФУ/совместимость — ВЫПОЛНЕНО (`28ebb30`)

Спецификация — в истории чата (v3, решения пользователя: «Списан» терминальный;
жёсткая совместимость модель↔модель; закупка заявками (модель+кол-во); частичная
приёмка остаётся в заявке; ресурс+страницы из Zabbix item «Page count total»;
приёмка = N единиц сразу; WASTE отдельным «цветом»). B1 реализована, впереди B2–B5.

**Что есть после B1:**
- миграция `c4a71c9e2b10` (накатана на dev): mfp_model, cart_model, cart_compat,
  cartridge, cartridge_event, purchase_request/item. Native-enum метки — ИМЕНА
  участников (K/IN_USE/DRAFT…), как у ci_status; partial-unique
  `uq_cartridge_mfp_slot(mfp_id,color) WHERE status='IN_USE'` — «один картридж
  в слот МФУ» гарантирован БД.
- `app/cartmodels.py`: normalize_model (NFKC+casefold+кириллические омоглифы+
  выброс «kyocera»+дефисный канон) и suggest_mfp_canonicals (TK-1/5/8 → подстроки
  канона; эвристика!).
- API `/api/mfp-models`, `/api/cart-models` (RBAC: чтение всем; модели
  ENG+ADMIN; канон-манипуляции discover/rename/aliases/delete/suggest-apply
  ADMIN; защита 409).
- UI `/cart-models` (вкладка моделей + вкладка канона с discover; в меню после
  ИТ-Активов; кнопки по canWrite/isAdmin).
- Dev-БД: канон 5 моделей МФУ засеян discover-apply (aliases покрыли
  « TASKalfa 2554ci» и «M5521сdn» с кириллицей). Каталог картриджей пуст —
  админ заводит модели/совместимость в UI (ресурсы из каталога производителя!).

**B2 (следующая фаза) контракты:** CartridgeService с ALLOWED-автоматом
(in_stock↔in_use↔service→discarded), переходы install/remove (жёсткая
совместимость + занятость слота + installed_counter из attributes.pages_total),
реестр /cartridges + фильтры + CICard-блок слотов + smoke 16. Таблицы уже есть.

**Harness-уроки этого захода:**
- Тестовая БД (cmdb_test) переживает правку миграции, которая уже применена
  (alembic_version в head) — при изменении unfinalized ревизии нужен
  `DROP DATABASE cmdb_test WITH (FORCE)`, conftest пересоздаёт и накатывает заново.
  Иначе — ложные DataError «значение не помещается» из-за старых меток enum.
- Alembic-enum: sqlalchemy.Enum(PyEnum) пишет в native-enum ИМЕНА — pg-типы в
  миграции должны быть в тех же метках (регистр ВАЖЕН).
- Проверка «модалка закрыта» scope-by-title невозможна: leave-анимация antd
  в jsdom не завершается — оставить трюк с первым скрытым GS-wrap (см. урок 27.10).
- В ui_smoke точка вставки перед «// 14. R3-2» — это admin-территория; для
  viewer-проверок нужен блок внутри viewer-ветки (15v).

**Проверено:** pytest **247** (+6), vitest 14, lint 0, build; admin+viewer smoke
ALL PASSED (шаги 15/15v); задеплоено (backend restart, alembic upgrade dev,
frontend rebuild).

## Session Handoff — 2026‑10‑27: Фича — глобальный фильтр «Локация» в реестре КЕ — ВЫПОЛНЕНО (`eb83e8d`)

Сценарий: сначала сузить по локации, затем выбирать тип. Серверный exact-фильтр
`?location=` (рабочий ключ `locations`, исторический `location`) добавлен в
GET /api/ci, /grouped и /export — плоский/групповой режимы, «Показать всё» и
CSV фильтруют одинаково. /api/ci/meta получил `locations` (distinct
фактических значений — источник options). В CIList — Select «Локация»
(allowClear, showSearch) ПЕРЕД «Тип КЕ», состояние в URL.

**Важные harness-находки (этот день!):**
1. **Пользователь чистит dev-БД**: за неделю исчезли тестовые КЕ (a-pc и др.) —
   9k падал на «нет строк». Исправлено самовосстановлением фикстуры (идемпотентно,
   admin-ветка). Любые новые шаги — только с собственными tmp-данными.
2. **GS-«якорь» ритуал 7b был самообманом**: wait `input.global-search-input`
   проходил вакуумно (закрытый GS без destroyOnClose остаётся смонтированным —
   input живёт в DOM всегда). Реальный reopen/закрытие теперь: ждать ВИДИМОГО
   wrap'а GS, кликать ✕, loop до стабильных ~300 мс, повторный guard перед
   набором в пикере. Симптом без этого: R2-2 — rc-select терял searchValue
   (поздний onOpen/focus-таймер → blur → clear до 300мс debounce) и запрос
   не уходил вообще.
3. **Модалка связи НЕ проверяема scope-по-заголовку**: ant-zoom leave в jsdom
   не завершается, wrap остаётся видимым вечно — проверка «закрыта» обязана
   оставаться на ПЕРВОМ (скрытом GS-)wrap контракте. Не «улучшать» до title-scope.
4. **rc-select clear-иконка**: слушает mousedown/mouseup — диспатчить только
   'click' недостаточно (снять фильтр ✕ в 5d).
5. Smoke-блоки, создающие данные, гейтить `if (!VIEWER)` (helpdesk не может POST).

**Проверено**: pytest **241** (+2: location-фильтр list/grouped/combo + meta),
vitest 14, lint 0, build; admin+viewer smoke ALL PASSED (новый 5d). Задеплоено.

## Session Handoff — 2026‑10‑20: Фича — удаление атрибута из КЕ — ВЫПОЛНЕНО (`413df43`)

`DELETE /api/ci/{ci_id}/attributes/{key}` (ADMIN/ENGINEER, 204): переприсваивание
словаря `ci.attributes` без ключа; regex имени `[A-Za-z0-9_]{1,64}` (422), ключа
нет — 404; обязательный деф типа защищён 422 (в конструкторе снимается). Аудит —
`log_model_changes` (старое→новое в history карточки). Extra-ключи (после правки
конструктора) раньше было НЕ убрать — PATCH-валидатор отвергает неизвестные ключи,
форма их не показывает; теперь это штатный путь.

UI: в блоке «Атрибуты» danger-кнопка + Popconfirm только если ключ реально есть в
attrs (`Object.hasOwn`) и canWrite; reload после успеха. Хелпдеск — ничего лишнего
(viewer-smoke «кнопок записи нет» зелёный).

**Smoke-урок**: assert по body-text провалился — аудиторский history-экспонат
содержит СТАРОЕ значение атрибута, оно остаётся в тексте карточки после удаления.
Проверка: исчезновение кнопки `[aria-label="Удалить атрибут <key>"]` + GET detail.

**Stage-приём для смешанных файлов** (повторно): CICard снова чужие 4 Empty-строки
+ мои правки — stage через `git hash-object -w` + `update-index --cacheinfo`
(worktree minus чужие строки); проверка `git diff --cached | grep -c чужое` = 0.

**Проверено**: pytest **239** (+2), vitest **14**, lint **0**, build; admin +
viewer smoke ALL PASSED (новый шаг 13n); задеплоено (backend restart + frontend
rebuild).

## Session Handoff — 2026‑10‑20: Пакет — UI-usability P2 (все 5 пунктов) — ВЫПОЛНЕНО (`3c33750`)

Реализован весь P2 обзора (коммит `3c33750`; P1-пакет к этому моменту уже запушен — origin на `8216e16`):

1. **Live-preview инвентарных номеров**: новый GET
   `/api/admin/integrations/inventory/preview?template=…` — рендерит пример тем
   же `inventory.render_number` (seq = last_seq+1, тип-пример «server»), без {seq}
   → `{ok:false, error}`; счётчик не двигается (тест). InventoryCard: Form.useWatch
   + debounce 350 мс → «Пример: ИВ-…».
2. **Этапы ЖЦ — ColorPicker + сброс**: в LifecycleSection рядом с «цвет Tag» —
   antd ColorPicker (`format=hex, disabledAlpha, showText`), пишет `st.hex`
   (onChangeComplete); Tag-превью красится по hex. Кнопка «К значениям по
   умолчанию» ← новый GET `/integrations/lifecycle/defaults` (копия DEFAULTS с
   order/enabled; копия обязательна — иначе mutate модуля). Сброс = только правка
   формы, dirty-тег подсказывает сохранить.
3. **Якоря CICard**: Space из Typography.Link (`#ci-main/attrs/rels/sw/alarms/
   history/moves`) после тулбара; у карточек `id` + `scrollMarginTop:8`. Без
   antd Anchor — в 5.29 он vertical-only; ссылки ловятся клавиатурой и не
   конфликтуют с R4-2 (не кнопки).
4. **Топология — легенда статусов**: блок `.graph-legend` дополнен чипами точек
   статуса (в data узлов есть только statusLabel/statusColor — дедуп по метке).
5. **Настройка колонок (бывш. U18)**: новый компонент `ColumnSettings`
   (Popover+Checkbox.Group, контролируемый). В CIList 7 опциональных колонок
   помечены `colKey`; `hiddenCols` → localStorage `cmdb:ci-hidden-cols`;
   `visibleColumns`Feed в GroupedTable/DataTable. «Имя»/«Действия» — всегда.

**Хarness-уроки (jsdom/smoke/antd)**: antd ColorPicker — в /admin/settings
безопасен (R4-2 сканирует 7 других экранов); шаг 13m не трогает новые контролы —
совместимость сохранена. В CIList `columns` пересоздаётся каждый рендер —
useMemo от него бесполезен (линт warn), обычный filter честнее.

**Чужой WIP (важно!)**: CICard/Settings/Topology содержали чужие правки
empty-text'ов, а в CICard часть моих и чужих правок слиплась в ОДИН hunk —
поханковый фильтр теряет мои строки. Надёжный приём: stage содержимого
«worktree − чужие строки» через `git hash-object -w` + `git update-index
--cacheinfo` (чужое остаётся в worktree как unstaged). Проверка после:
`git diff --cached | grep -c <чужие маркеры>` = 0, мои id в индексе = 7.

**Проверено**: pytest **237** (+2: preview/defaults), vitest **14**, lint **0**,
vite build; admin + viewer smoke ALL PASSED; задеплоено (backend restart,
frontend rebuild).

## Session Handoff — 2026‑10‑20: Пакет — UI-usability P1 (все 6 пунктов) — ВЫПОЛНЕНО (`4a68c1e`)

По итогам UI-обзора реализован весь список P1 (коммит `4a68c1e`, впоследствии запушен — origin содержит `8216e16`):

1. **Полоса выбора** (CIList): antd Alert «КЕ выбрано: N · учитываются и строки
   вне текущей страницы» + кнопки «Снять выбор»/«Переместить на сотрудника» —
   вместо теряющейся кнопки в тулбаре. Выбор живёт в `selectedKeys` + `selCache`
   (useRef Map id→строка: antd `onChange(keys, rows)` отдаёт строки и для
   preserve-ключей; кэш чистится при снятии/после успешного перемещения).
2. **Предпросмотр в BulkMoveModal**: проп `cis` (строки из selCache) — список
   «имя — сейчас на: managed_by», при выборе цели помечаются «уже за ним —
   пропустим» (`r.employee_id === toEmpId`); «… и ещё N» если строк нет в кэше.
   Прямой `antd Table` запрещён линтом (UI-план §11.2) — лёгкий div-список.
3. **Segmented групп** — обёртка `overflowX:auto` (13+ типов не ломают тулбар).
4. **DataTable**: `sticky` заголовки + `showQuickJumper` (везде, где pagination).
5. **Settings — вкладки**: «Интеграции» (Zabbix, Сопоставление, AD) / «Документы
   и номера» (Организация, Инвентарные, QR) / «Система и справочники» (Auth,
   Lifecycle). antd Tabs не размонтирует посещённые панели — формы не теряются
   при переключении. **Dirty-guard**: `useLeaveGuard(dirty)` (beforeunload) +
   Tag «не сохранено» в заголовке каждой из 7 карточек-форм (Lifecycle —
   сравнение JSON-снимка, т.к. без Form). SPA-блокер (useBlocker) требует data
   router — сознательно вне объёма.
6. **Поиск `q`** (backend `_ci_conditions`): теперь + `inventory_no`, `inv_no`,
   `locations` (jsonb) и `managed_by` (текст). Placeholder: «Поиск: имя, IP, ОС,
   инв. №, локация, ответственный» — старый префикс «имя, IP» сохранён, smoke
   селекторы `placeholder*=` не сломались.

**Smoke-адаптации**: шаг 13 — клик по вкладкам настроек через `antTab(name)`
(клик по `.ant-tabs-tab-btn` — outer div не слушает); 13h — бар «КЕ выбрано: 2»
вместо счётчика в кнопке + assert предпросмотра (`modal` содержит SMOKE-BULK-A);
13k/13l — `antTab('Документы')`, 13m — `antTab('Система')` после goto.

**Чужой WIP**: Settings.jsx и DataTable.jsx содержали чужие правки
(«Правил пока нет», «Здесь пока пусто») — стажились через `git apply --cached`
с поханковым фильтром; в worktree остались незакоммиченными.

**Проверено**: pytest **235**, vitest **14**, lint **0**, vite build,
`npm run smoke` + `UI_VIEWER=1 npm run smoke` — ALL PASSED. Задеплоено
(backend restart, frontend image rebuild).

## Session Handoff — 2026‑10‑20: Фича — редактирование этапов жизненного цикла в настройках — ВЫПОЛНЕНО

**Goal.** По запросу: в «Настройках» — редактирование этапов жизненного
цикла КЕ и ИТ-актива.

**Модель:** этапы = значения enum (CIStatus: purchased→…→archive;
ItAssetStatus: planned/in_use/retired) — коды неизменяемы (они в БД/API);
настраивается ВИТРИНА: подпись (label), цвет Tag, порядок, вкл/выкл
(скрытый этап не предлагается в ФОРМАХ выбора; фильтры реестров остаются
полными — старые записи с выключенным этапом должны находиться).

**Что сделано:**
- **Бэк:** новый `app/lifecycle.py` — настройка
  `integration_setting(key='lifecycle')` = {ci:[...], it:[...]} +
  saved-флаг (пока настройку не сохраняли, фронт НЕ перебивает свои
  дефолты из status.js — дефолты бэка зеркалят status.js, включая текущее
  «В развёртывании»); `_merge`/`clean_stages`: enum-валидация, trim/дедуп,
  до 20 полей, 422 русскими текстами. admin.py: GET
  `/api/admin/integrations/lifecycle` — всем аутентифицированным, PUT —
  ADMIN, аудит. ЭКСПОРТЫ: `ci.py`/`it_assets.py` CSV берут label из этой же
  настройки (`lifecycle.labels(db,'ci'/'it')`) — что видно в UI, то и в
  файле (раньше была вторая копия подписей в export.py; экспорт по-прежнему
  работает и без сохранённой настройки — дефолты).
- **Фронт:** новый стор `src/lifecycle.js`: `bootstrapLifecycle()` грузится
  в AuthProvider при входе (auth.jsx), при `saved` МУТИРУЕТ карты
  STATUS_META/ASSET_STATUS_META (label/color/hex/hidden/order) и
  пересобирает порядок ключей; событие `cmdb:lifecycle` + `useLifecycle()`
  в AuthProvider перерисовывают дерево — теги/фильтры/формы/дашборд
  подхватывают без F5. `visibleStatuses(kind)` — опции форм без скрытых.
  CIFormModal: скрытый этап показан disabled с пометкой «(скрыт)» (иначе
  редактируемая КЕ со скрытым этапом теряла подпись). ItAssets: рендер-тайм
  `statusLabel/statusColor` вместо снапшотов на ините (иначе витрина их
  не догоняла). Статусы в ведомости сотрудника/акте — через те же карты,
  тоже обновляются.
- **Settings:** карточка «Этапы жизненного цикла»: две секции (КЕ /
  ИТ-Активы), на строку: Tag(key), ввод подписи, ввод цвета, Switch
  «Виден в формах», ↑/↓ порядок; «Сохранить этапы» → PUT +
  bootstrap(true). save() читает списки через `ciRef/itRef` (под jsdom
  найден stale-closure: DOM aria обновлялся, PUT нёс старые значения —
  после перехода на ref 13m зелёный; в браузере безвредно, но честнее).
- **Smoke 13m:** настройки → карточка → переименовать deployment в
  «ПИЛОТ-<ts>» → скрыть archive кликом Switch (waitFor aria-checked=false)
  → Сохранить → toast → GET: label+enabled → в реестре фильтр «Статус»
  содержит новый этап. finally — возврат исходного набора (строка
  настройки остаётся saved с дефолтными значениями — не видно).
- **Тесты:** pytest **235** (+3: GET/PUT роли и валидации; roundtrip с
  дофолчиванием; label из настройки попадает в CSV-экспорт КЕ).

**Поймано по пути (опять!): я продолжал слать по ДВЕ команды в одном
сообщении** — они исполняются параллельно и успели: устроить гонку двух
смоков на одной БД (13h/13m падали «волшебными» таймаутами), оставить
4 зомби-pytest контейнера (дедлок на общей тест-БД; вылечено
`docker rm -f` + одиночным прогоном), рассинхронизировать stage-патчи.
Правило закреплено: одна мутающая/тестовая команда на сообщение. Также:
`process.exit` в отладочных копиях смока пропускает finally → мусорил
настройку lifecycle в dev-БД (вылечено PUT-ом дефолтов вручную).

**Проверено:** ui_smoke admin + viewer — ALL PASSED; pytest 235; lint 0,
vitest 14. Деплой: backend restart, frontend image rebuild (задеплоено;
lifecycle-настройка dev-БД приведена к дефолтам). **Коммит:** код —
`a508930` (ItAssets.jsx/Settings.jsx стейджались ПО ХАНКАМ: чужие
emptyText/row-clickable правки остались в unstaged WIP; CICard.jsx на этот
раз не трогали вовсе).

---

## Session Handoff — 2026‑10‑20: Фича — параметры генерации QR-кода КЕ — ВЫПОЛНЕНО

**Goal.** По запросу: в Настройках — выбор, какие параметры КЕ кодируются
в идентификационный QR.

**Что сделано:**
- **Бэк:** новый `app/qr.py` — настройка `integration_setting(key='qr')` =
  {fields: [...]} (дефолт = исторический набор карточки: inventory_no, name,
  description, managed_by, serial). Эндпоинты в admin.py: GET
  `/api/admin/integrations/qr` — всем аутентифицированным (QR на карточке
  рендерится и хелпдеску), PUT — только ADMIN; clean_fields: trim/дедуп,
  ≤20 полей по ≤64 симв., пустой список — 422 с русским текстом; аудит.
- **CICard:** payload QR собирается по настройке (`qrConfList` +
  CI_QR_DEFAULT_FIELDS как фолбек при сбое GET): стандартные ключи
  (id/name/type/status/description/managed_by/inventory_no — с историческим
  фолбеком инв. номера на ID КЕ) берутся из полей КЕ; прочие ключи —
  атрибуты (подпись: конструктор типа → CI_QR_ATTR_LABELS → сам ключ).
  IdentityQr не тронут (пустые значения отсекает и раньше).
- **Settings:** карточка «QR-коды» — Select `mode=tags` (стандартные поля +
  частые атрибуты, свободный ввод ключа любого атрибута по Enter), порядок
  списка = порядок строк в QR. Новый модуль `src/qrFields.js` — вокабуляр
  подписей (status.js не трогали — там чужой WIP).
- **Тесты:** pytest **232** (+1: роли/валидация/нормализация/round-trip).
  Smoke **13l**: карточка → mousedown-селект «ID КЕ» → Сохранить → toast →
  GET fields содержит id → finally возврат исходного набора; шаг 6c (QR
  svg + перегенерация) зелёный с новым билдеромpayload в обеих ролях.

**Проверено:** lint 0, vitest 14, ui_smoke admin + viewer — ALL PASSED;
backend restart + frontend image rebuild (задеплоено). **Коммиты:** код —
`9a85d6c` (CICard.jsx/Settings.jsx стейджились ПО ХАНКАМ: чужие
emptyText-правки остались в unstaged WIP), доки — следующим.

**Урок (в который раз):** два параллельных вызова, трогающих один файл
(Даже HANDOFF/один коммит) → гонка и дубли; тяжёлые правки — строго одной
командой за раз.

## Session Handoff — 2026‑10‑19: Мелочь — колонка «Локация» в реестре КЕ — ВЫПОЛНЕНО

По запросу: столбец «Локация» из атрибутов КЕ. CIList — колонка после
«Инвентарный №»: `attributes.locations` (фактический ключ конструктора в
живой БД — заведён на всех типах) с запасным `location`, '—' если пусто;
значения — строки ('Краснодар', 'Изобидный'). Бэк не менялся (атрибуты
уже в CIOut). Smoke: общий шаг «реестр КЕ — таблица» теперь проверяет обе
атрибутные колонки («Инвентарный №», «Локация»). ui_smoke admin+viewer —
ALL PASSED, lint 0, vitest 14; фронт пересобран/задеплоен. Коммит —
следующий (CIList.jsx, ui_smoke.mjs). Чужой WIP не затронут.

---

## Session Handoff — 2026‑10‑19: Фича — инвентарные номера (шаблон в настройках + колонка в реестре) — ВЫПОЛНЕНО

**Goal.** По запросу: генерация инвентарных номеров по шаблону из Настроек
и колонка «Инвентарный №» в реестре КЕ.

**Что сделано:**
- **Бэк:** новый модуль `app/inventory.py` — настройка `inventory`
  (IntegrationSetting): `{template, last_seq}`; плейсхолдеры шаблона
  `{seq}` / `{seq:N}` (обязателен), `{yyyy} {yy} {mm} {dd}`, `{type}`.
  Эндпоинты в `admin.py`: GET/PUT `/api/admin/integrations/inventory`
  (PUT — только ADMIN, валидация {seq} → 422) и POST
  `/api/admin/inventory/generate` {count≤2000, type_code?, name_contains?}
  — выдаёт номера КЕ без `inventory_no`/`inv_no`: кандидатов фильтруют
  тип/подстрока имени, сквозной `last_seq` продолжается, занятые значения
  пропускаются (уникальность по всей базе), для типов без атрибута
  определение `inventory_no` создаётся автоматически (иначе его отверг бы
  валидатор конструктора), аудит на каждую выдачу.
- **Фронт:** карточка «Инвентарные номера» в Настройках (шаблон+Сохранить,
  «Выдача номеров»: Сколько/Тип КЕ/Имя содержит, Popconfirm «Выдать»,
  показ last_seq и результата списком); в `CIList` — колонка
  «Инвентарный №» (атрибуты inventory_no/inv_no, '—' если пусто).
- **Тесты:** `test_inventory.py` (роли/валидация; сквозная генерация:
  счётчик, dry_run ничего не пишет и не двигает сохранённый last_seq,
  атрибут-деф заведён, аудит) → pytest **231**.
- **Smoke 13k:** колонка в реестре → настройки: сохранить шаблон
  `SMOKE-<ts>-{seq:3}` → фильтр по ИМЕНИ временных КЕ (реальные не
  трогаем!) → Popconfirm «Выдать» → «Сгенерировано: 2» → номер на КЕ по
  API и виден в колонке; finally: удаление временных КЕ + ВОССТАНОВЛЕНИЕ
  исходного шаблона (last_seq остаётся — счётчик монотонный, это норма).

**Поймано по пути:** карточка настроек с `loading` содержит только заголовок
— ждать надо появления «Шаблон номера» внутри неё; И ещё раз: ПАРАЛЛЕЛЬНЫЕ
`docker compose run tests pytest` дедлокачатся на общей тест-БД (4 зомби-
контейнера выселены) — тесты гонять СТРОГО по одному вызову за сообщение.

**Проверено:** pytest 231, lint 0, vitest 14, ui_smoke admin+viewer — ALL
PASSED; frontend image rebuild + backend restart (задеплоено). Чужой WIP
(export.py, App.jsx, index.css и др.) не трогали и не коммитили.
**Коммит:** код — следующим (inventory.py, admin.py, test_inventory.py,
Settings.jsx, CIList.jsx, ui_smoke.mjs).

---

## Session Handoff — 2026‑10‑19: Фича — фильтр по группам кнопками в реестре КЕ — ВЫПОЛНЕНО

**Goal.** По запросу: у тумблера «Группировать по типу» — кнопки-фильтр по
группам (типам КЕ).

**Что сделано:**
- CIList: `Segmented` («Все» + тип из справочника) рядом с тумблером;
  связан с тем же `st.type`, что и селект «Тип КЕ» (setSt → URL ?type=,
  серверный фильтр, синхрон двусторонний: выбор в одном контроле видно в
  другом). В сгруппированном виде остаётся только выбранная секция.
- Smoke 5c: чистый старт /ci (шаг 5 оставлял ?type=server — на нём клик по
  уже выбранной radio не даёт change/запроса!), клик по группе → ?type= +
  запрос /api/ci?type= + синхрон с селектом; «Все» → снятие. 5b перед этим
  ждёт исчезновения .grouped-table-group («Всего:» есть и в постраничных
  таблицах групп — гонка).

**Проверено:** ui_smoke admin + viewer — ALL PASSED (новый 5c), lint 0,
vitest 14; фронт пересобран/задеплоен. Коммит — следующим (CIList.jsx,
ui_smoke.mjs). Чужой WIP (export.py, App.jsx, index.css и др.) не трогали.

---

## Session Handoff — 2026‑10‑19: Фича — копирование КЕ из реестра — ВЫПОЛНЕНО

**Goal.** По запросу: в реестре КЕ добавить копирование конфигурационной
единицы.

**Что сделано:**
- **CIFormModal** — третий режим `duplicate`: предзаполнение из оригинала
  (тип, статус, описание, ответственный, атрибуты), имя `«… (копия)»`,
  submit — POST (новая КЕ), заголовок «Копирование: …», okText «Создать
  копию». `zabbix_host_id` НЕ копируется сознательно (в БД уникален —
  копия хоста недопустима; форма его и не отправляет).
- **CIList** — колонка «Действия» (только canWrite; viewer'у колонки нет) с
  кнопкой-копией (`CopyOutlined`, доступное имя «Копировать КЕ: <имя>»);
  click/Enter по кнопке изолированы stopPropagation — строка-ссылка не
  уводит в карточку. Группированный вид наследует колонку (action-колонка
  без sorter/dataIndex проходит фильтры GroupedTable).
- **Smoke 13j** — полный цикл: API-оригинал → переход в реестр с q → клик
  по кнопке → предзаполнение имени и описания в модалке → «Создать копию»
  → toast → total=2 по API; finally чистит обе КЕ.

**Важно (чужой WIP!):** в рабочем дереве обнаружены НЕКОММИЧЕННЫЕ правки
~19 файлов от 15–19 октября (тексты пустых состояний карточек, метка
статуса «В развёртывании» в `export.py`/`status.js`, Login/Topology/
Settings/Sync/ItAssets/Licenses/App.jsx/index.css и пр.) — не трогал и НЕ
коммитил. Из-за их копипасты («…добавьте кнопкой „Установить ПО“» в
пустом состоянии) падал viewer-смок: наивная проверка `text().includes`
ловилась на ТЕКСТ подсказки, а не на кнопку (кнопки ролью gated корректно —
проверено в CICard). Исправление харнесса в моём коммите: viewer-проверка
теперь ищет среди `<button>` (как R4-2). Замечание пользователю: хелпдеску
теперь виден совет «добавьте кнопкой…», которой у него нет — возможно, стоит
гейтить текст подсказки по canWrite (решение за автором WIP).

**Проверено:** pytest 229 (бэк не менялся), lint 0, vitest 14, build OK,
ui_smoke admin — ALL PASSED (13j зелёный), viewer — ALL PASSED.
Задеплоено: frontend image rebuild (в образ попал и чужой WIP — работа в
дереве). **Коммит:** код — `006a85b` (CIFormModal/CIList/ui_smoke), доки —
следующим.

---

## Session Handoff — 2026‑10‑15: Фича — клик по сотруднику + печатная ведомость закреплённых КЕ — ВЫПОЛНЕНО

**Goal.** По запросу: в справочнике «Сотрудники» при клике по ФИО выводить
все КЕ, где сотрудник — ответственный, и дать печать этого отчёта
ведомостью.

**Найдено по пути (важнее самой фичи):** в R4‑1 при переводе ссылок ФИО на
`activatable()` потерян `onClick` — **мышью drawer не открывался вообще**
(работал только Enter с клавиатуры). Smoke это не ловил (ни один шаг не
кликал по ФИО) — регрессия жила с этапа R4. Исправлено (onClick + activatable
вместе), шаг 13i теперь регулярно стережёт именно клик.

**Что сделано:**
- **Бэк (`employees.py`):** единый фильтр `_responsible_filter(emp)` —
  КЕ, где сотрудник ответственный: по связи `employee_id` **ИЛИ** по тексту
  `managed_by == full_name` при отсутствии ссылки (КЕ, созданные/импортированные
  до появления сотрудника в справочнике, «держатся» на нём, пока ссылка не
  проставится при сохранении КЕ). Применён в трёх местах, которые могли
  разойтись: список drawer'а `/cis`, счётчик `cis_count` (список и карточка
  сотрудника), ведомость. Новый `GET /api/employees/{id}/report`
  (`EmployeeReportOut`/`Item` в schemas) — ФИО/должность/отдел + реквизиты
  организации (настройка `org`, как у акта) + позиции (название, тип из
  CIType, статус, серийник/инвентарник из атрибутов `serial`/`inventory_no`
  /`inv_no`), сортировка по имени, лимит 2000. Auth-only (ведомость может
  смотреть и helpdesk).
- **Фронт:** страница `EmployeeReport.jsx` по маршруту
  `/employees/:id/report` (вне AppLayout, RequireAuth — тот же паттерн, что
  `/ci/:id/act/:movementId`; печать через штатные классы `.movement-act*` +
  `@media print`). В drawer'е справочника — кнопка «Печать ведомости»
  (`Drawer.extra`, Link). На бланке: шапка организации, заголовок «ВЕДОМОСТЬ
  ИТ-АКТИВОВ, ЗАКРЕПЛЁННЫХ ЗА СОТРУДНИКОМ», строки таблицы, «Итого», поля
  подписей, отметка «Сформировано в CMDB Портал <время>». Статусы — метки из
  `status.js`, даты — `lib/format` (стражи R1 не затронуты).
- **Тесты:** `test_employee_report_and_text_managed_by` — КЕ создана ДО
  сотрудника (ссылки нет, только текст) → `/cis`, `cis_count` и `/report`
  видят её; чужая ведомость пуста; 404 для несуществующего. Атрибуты
  в тесте объявляются в конструкторе типа идемпотентно (201/409 — в сиде
  `serial` уже есть) → pytest **229**.
- **Smoke 13i:** полный e2e — API-создание КЕ с `managed_by` (сотрудника
  ещё нет) → создание сотрудника → goto `/employees?q=` → **клик мышью**
  по ФИО → drawer с текстовой КЕ → «Печать ведомости» → страница
  «ВЕДОМОСТЬ…» с ФИО/КЕ → кнопка «Печать» с иконкой → «К сотрудникам»
  → cleanup (DELETE КЕ и сотрудника в finally).

**Проверено:** lint 0, vitest 14, build OK; ui_smoke admin — ALL PASSED
(13i зелёный, регрессия клика закрыта навечно), viewer — ALL PASSED;
pytest 229. Задеплоено: backend restart, frontend image rebuild.
**Коммит:** код — `0c9febc`, доки — следующим (в main, не пушить без
запроса).

**Дальше (если попросят):** нумерация инвентарей/итог по типам в ведомости,
подпись «комиссия» — по желанию; экспорт ведомости в CSV.

---

## Session Handoff — 2026‑10‑14: Фича — «что на сотруднике числится» в модалках перемещения — ВЫПОЛНЕНО

**Goal.** По запросу: при выборе сотрудника при перемещении (одиночном и
групповом) сразу видеть, какие КЕ на нём уже числятся.

**Что сделано (всё фронт, бэк не трогали — эндпоинты уже были):**
- Новый `components/EmployeeCisSummary.jsx`: по выбору в пикере
  (`Form.useWatch('to_employee_id')`) тянет `/api/employees/{id}/cis`
  (тот же источник, что drawer справочника) и показывает Alert: «За
  сотрудником числится КЕ: N» + первые 10 имён («… ещё M»), либо «не
  числится ни одной». Второстепенная информация — ошибка загрузки
  подавляется молча (не мешает перемещению).
- Встроено в **обе** модалки: `MoveModal` (карточка КЕ) и `BulkMoveModal`
  (групповое). Плюс в подсказках пикера теперь видна загрузка:
  «ФИО — отдел · N КЕ» (`cis_count` уже отдаёт `/api/employees`).
- Smoke: шаг 13h усилен — после выбора сотрудника ждём «числится» в
  модалке (формулировка детерминирована для обеих веток).

**Поймано по пути (важный урок harness'а — R2-2 «модалка связи закрыта»
начал падать сам собой, на НЕизменённом коде):** проверка закрытия zoom-
модалки в jsdom исторически проходила не потому, что antd-leave-анимация
завершается (она в jsdom НЕ завершается — нет animationend, обёртка
вечно висит в `ant-zoom-leave-active`), а потому что ПЕРВЫМ в DOM стоял
скрытый wrap глобального поиска (display:none, создан на шаге 3c) — на
него и натыкался `doc.querySelector('.ant-modal-wrap')`. У пользователя
в БД у карточки /ci/36 появились перемещения → шаг «Акт» стал кликабельным
→ переход на `/ci/:id/act/...` (маршрут ВНЕ AppLayout) перемонтировал
оболочку и УБРАЛ якорь → проверка упёрлась в залипшую обёртку. Фикс в
smoke: перед открытием модалки связи заново открыть/закрыть глобальный
поиск (`transitionName=""` — мгновенное скрытие) и восстановить якорь;
комментарий в шаге объясняет механизм. Диагностика велась ad-hoc копиями
смока с дампами DOM (main-файл не засорялся); временныеinstrument'ы в
CICard сняты.

**Проверено:** lint 0, vitest 14, build OK, ui_smoke admin — ALL PASSED
(включая новые ассерты 13h), viewer — ALL PASSED; backend не менялся
(228 в силе). Задеплоено: frontend-образ пересобран/пересоздан.
**Коммит:** код — `a828197`, доки — следующим (в main, не пушить без
запроса).

---

## Session Handoff — 2026‑10‑14: Фича — групповое перемещение КЕ на сотрудника — ВЫПОЛНЕНО

**Goal.** По запросу пользователя: выделить КЕ в реестре и переместить
сразу несколько на одного сотрудника (одиночное перемещение было только
из карточки).

**Что сделано:**
- **Бэк:** `POST /api/ci/move/bulk` (`ci.py`) — тело `CIMoveBulkIn`
  (наследует `CIMoveIn`: to_employee_id + реквизиты акта, + `ci_ids`
  1…200). Логика одиночного move вынесена в `_apply_move(db, ci, to_emp,
  payload, username)` (снимок сторон + переназначение + аудит, без commit) —
  общий код single/bulk, расхождение невозможно. Семантика частичного
  успеха: уже закреплённая за тем же сотрудником / отсутствующая КЕ —
  запись в `failed` (`MoveFailedItem`), остальных не блокирует; дубликаты
  id внутри запроса схлопываются. Ответ `CIMoveBulkOut{moved, failed}` (200),
  роль — ADMIN/ENGINEER как у одиночного.
- **Фронт:** `CIList` — мультивыбор (чекбокс-колонка через `rowSelection`
  antd, `preserveSelectedRowKeys` — выбор живёт между фильтрами/страницами),
  кнопка «Переместить на сотрудника (N)» в тулбаре (только canWrite),
  клик по чекбокс-колонке больше не ведёт в карточку (guard в `rowClickCi`).
  `GroupedTable` — прокидка `rowSelection` (в сгруппированном виде выбор
  тоже работает, единый контроль selectedRowKeys). Новый `BulkMoveModal` —
  поля как у одиночного move (пикер сотрудника, общие реквизиты акта,
  основание по умолчанию из org.basis, guard незакрытой формы R4‑4);
  после успеха — вид «Результат» (Перемещено N / пропущено M + список
  причин) и «Готово»; при нулевом успехе форма остаётся для повтора.
  Акт по-прежнему печатается на каждую КЕ (из журнала/карточки) — общий
  номер акта группирует строки журнала (q=номер).
- **Тесты:** `test_move_bulk_to_employee` (частичный успех, дубликат id,
  несуществующая КЕ, общие реквизиты в журнале, аудит на каждую),
  `test_move_bulk_validation_and_roles` (пусто/>200/неизвестный
  сотрудник=422, viewer=403, КЕ не тронута) → pytest **228**.
- **Smoke:** шаг 13h — полный цикл: две временные КЕ (с предочисткой
  следов прерванных прогонов), мультивыбор чекбоксами, модалка, пикер
  сотрудника с опцией из выпадающего (фильтр по не-hidden dropdown),
  номер акта, «Перемещено: 2», журнал `q=act` = Всего: 2, cleanup DELETE
  (с предочисткой leftovers). Чекбокс-колонка не затронула R4-2-страж:
  скан проверяет `button`, а antd-чекбоксы — `input`.

**Поймано по пути (важно для будущих smoke-правок):**
1) декоратор `@router.post("/{ci_id}/move")` остался «висеть» над вставленным
   перед `move_ci` хелпером — эндпоинт начал отдавать 422 (helper стал
   route-handler'ом); хелперMoved выше декоратора. 2) `useQueryState`
   односторонний (читает URL при монтировании) — goto тем же маршрутом
   с новым `?q=` фильтр НЕ применяет; в 13h заходят на /ci через другой
   маршрут (remount). 3) `q=SMOKE-BULK-${ts}` не подстрока имён
   `SMOKE-BULK-A-${ts}` — фильтр по константному префиксу + предочистка
   leftovers. 4) после первого клика чекбокса React перерисовывает строку —
   брать каждый раз СВЕЖИЙ unchecked input. 5) **два smoke-прогона параллельно
   делят dev-БД** — предочистка одного удаляет КЕ другого (фантомные фейлы);
   прогоны smoke строго последовательно.

**Проверено:** pytest **228 passed**, lint 0, vitest 14, `vite build` OK;
ui_smoke admin — ALL PASSED (включая 13h), viewer — ALL PASSED. Задеплоено:
backend restart, frontend пересобран/пересоздан. **Коммит:** код —
`fa738aa`, доки — следующим (в `main`, не пушить без запроса).

**Далее:** по желанию пользователя push; при желании — общий печатный акт
на группу (несколько позиций в одном акте) — отдельная фича, сейчас акт на КЕ.

---

## Session Handoff — 2026‑10‑14: UI Раунд 2, этап R3 — «Оболочка, сессия, доставка» — ВЫПОЛНЕН

**Goal.** Этап R3 (R3‑1…R3‑6): сжатие/кэш доставки, возврат после логина,
страховочный boundary над роутером, контекст antd-уведомлений, код-сплиттинг
входа, русская бренд-локаль.

**Что сделано (по задачам):**
- **R3‑1 доставка (nginx):** `src/frontend/nginx.conf` — `gzip on` (css/js/json/
  svg, level 6, min 1 KiB) + `map $uri $cmdb_cache_control`: `/assets/*` →
  `public, max-age=31536000, immutable` (хэш в имени), всё остальное (index.html и
  SPA-пути) → `no-store`; заголовок добавлен server-уровневым `add_header`
  (server-ные security-заголовки не теряются). `infra/nginx/cmdb.conf` — gzip на
  TLS-крае (API-JSON; origin-ные заголовки проходят насквозь). Приёмка curl'ом:
  `Content-Encoding: gzip` + immutable на /assets, `no-store` на /, `304` по
  If-None-Match, тоже через https — ОК.
- **R3‑2 redirect-back:** 401 в `api.js` больше НЕ делает `location.assign` —
  `clearToken()` + событие `cmdb:unauthorized`; `AuthProvider` слушает его и
  гасит сессию, `RequireAuth`/`AdminRoute` уходят на `/login` с
  `state={{from: location}}`, `Login` после успеха возвращает на исходный
  диплингк (без полной перезагрузки SPA). Юнит `api.test.js` переписан:
  событие есть, assign нет, `redirectOn401:false` — без события. Smoke-шаг 14:
  мягкий выход → логин → возврат на /licenses.
- **R3‑3 boundary выше роутера:** в `App.jsx` корень —
  `AntdApp > AsyncBoundary > AuthProvider > BrowserRouter` (внутренний
  AsyncBoundary в AppLayout с resetKey=pathname оставлен). Краш /login или
  печати акта теперь даёт экран восстановления, а не белый лист.
- **R3‑4 контекст уведомлений:** antd `<App>` (как `AntdApp`) оборачивает дерево;
  ~90 вызовов статического `message.*` в 11 файлах переведены на
  `const { message } = App.useApp()` (5 карточек Settings, 4 компоненты CICard,
  модалки Licenses/ItAssets/Users/Employees + страницы, CIFormModal, IdentityQr).
  ESLint-страж: `no-restricted-imports` antd `message` → обход ловится `npm run
  lint`. `message` добавлен в deps useCallback/useEffect (CIList/ItAssets).
- **R3‑5 код-сплиттинг:** `GlobalSearch` и `AppLayout` — `lazy` (Modal-код поиска
  и оболочка не грузятся на /login); `manualChunks` — только стабильный
  `vendor-react` (react/react-dom/scheduler/react-router*), остальное решает
  Rollup (цикл-урок P1‑2 не повторяем). `chunkSizeWarningLimit` честный: 500,
  предупреждений нет. **Входной чанк: 245.5 → 111.4 КБ gzip (−55%, норма ≥30%)**;
  в index.html только entry + vendor-react + CSS.
- **R3‑6 бренд/локаль:** `<title>CMDB Портал — учёт ИТ-активов…</title>`,
  `meta description`, `theme-color #1677ff`, `public/favicon.svg` (SVG-«стопка
  данных»; в Dockerfile добавлен `COPY public ./public` — без него фавикон
  уезжал в 404→index.html), BASE `useDocumentTitle` — «CMDB Портал», логотип
  шапки и заголовок логина — русские.

**Поймано по пути:** smoke-проверка «text().includes('Лицензии')» проходила по
пункту меню и dispatch'ил событие до commit маршрута (state.from брал
/admin/audit) — ожидание заменено на title+уникальную кнопку; двойной wrap
AntdApp (main+App) свёрнут в один (App.jsx).

**Проверено:** pytest **224 passed**; lint 0 (с новым guards); vitest **14
passed**; `vite build` зелёная без size-warning; ui_smoke admin + viewer —
**ALL PASSED** (новые шаги 14/15); curl-приёмка gzip/immutable/no-store/304 и
через TLS; favicon 200 image/svg+xml (origin + https). Задеплоено: frontend
пересобран (образ включает public/), nginx-край перезапущен, `nginx -t` ОК.

**Далее:** R4 «a11y, тема, формы, мобильность» — последний этап Раунда 2
(R4‑8 синхронизация справочников GRAPH_TYPE_META/FIELD закрывает и зеркало
меток статусов из app/export.py).

---


## Session Handoff — 2026‑10‑14: UI Раунд 2, этап R2 — «Масштаб 5000 КЕ» — ВЫПОЛНЕН

**Goal.** Этап R2 (R2‑1…R2‑8) из `UI_IMPROVEMENT_PLAN.md` §12: реестры/граф/экспорт/
пикеры перестают зависеть от объёма данных (цель ТЗ — 5000 КЕ). Фронт + бэк.

**Что сделано (по задачам):**
- **R2‑1 граф:** бэк `GET /api/ci/graph` — `limit` (дефолт 500, ge=20 le=2000),
  `root`+`depth` (BFS от КЕ по связям, 1..6), поля `truncated`/`total` в GraphOut.
  Фронт: баннер «Показаны не все узлы: X из Y — сузьте фильтры или ?root=&depth=»;
  root/depth в URL топа. Перф: полный клиентский TTI-замер в smoke (навигация →
  первые `.react-flow__node`), норма ≤1500 мс (факт 343 мс на dev).
- **R2‑2 `SearchSelect`** (новая, §11.1): серверный поиск `useDebouncedValue`+
  `useAsyncList` (abort+seq), bounded page (20…30, ≤50). Переведены ВСЕ пикеры:
  ItAssets-drawer (КЕ/ПО, раньше page_size=200 — теперь доступен любой id>200),
  Settings mapping (актив), CICard RelModal (КЕ) / InstallSwModal (ПО) / MoveModal
  (сотрудники, active_only), Licenses (фильтр «ПО» + модалка с `pinned` для
  редактируемой лицензии). Дампы page_size=200/500 из UI удалены.
  `LicenseWithUtil.software_name` — колонка «ПО» рендерится из строки, вкладка
  «ПО» — серверная пагинация (?sw_page).
- **R2‑3:** typeahead'ы RelModal/MoveModal теперь SearchSelect (debounce 300 +
  abort); юнит `SearchSelect.test.jsx`: 10 символов → ≤2 поисковых запроса,
  in-flight запрос отменяется (проверено на висяхих fetch), последний q полный.
- **R2‑4 серверный CSV:** `app/export.py` (BOM `;`+CRLF, экранирование формул
  `'` по OWASP, `StreamingResponse` страницами по 500 со своим SessionLocal).
  Эндпоинты `GET /api/ci/export`, `GET /api/it-assets/export` наследуют фильтры
  И sort/order реестра. Фронт: `downloadCsv()` (Blob; в jsdom нет createObjectURL —
  data-URL фолбэк), кнопки «Экспорт CSV» ходят на сервер; cap 2000 из UI убран.
- **R2‑5 группировка:** `GET /api/ci/grouped?per_group=50` и
  `GET /api/it-assets/grouped` (оконная `row_number()`, cap на группу + честный
  total). CIList/ItAssets: rows из групп; «Показать все» досчитывает группу
  параллельным `apiAll` (переработан: страницы через Promise.all); GroupedTable:
  пагинация 25/группу (DOM bounded), метка «N / total», индикатор усечения;
  groupKey/groupLabel стабильны (useCallback).
- **R2‑6 паритет списков:** sort/order белые списки — software (name/vendor/
  sw_type/version/created_at), licenses (+q по договору/имени ПО; sort expires_at/
  created_at/contract_number/purchase_qty/software_id), movements (с дефолтным
  desc для дат), audit (+q по логину/сущности/значениям; sort whitelist).
  `get_ci`: аварии `.limit(200)`. Журнал в UI получил сортеры (sort/order в URL).
  Новый `tests/test_api_contract.py` (12 тестов) — total/whitelist/ISO/limit+
  truncated/export-контракты/группировка/бизнес-окна/дефицит-уникальность.
- **R2‑7 даты лицензий:** новый `app/biztime.py` (бизнес-зона `BUSINESS_TZ`,
  дефолт Europe/Moscow; `days_left`/`expiring_bounds` — по КАЛЕНДАРНЫМ датам,
  сервер в UTC больше не расходится с MSK-пользователем на пограничных часах —
  раньше лицензия «сегодня» утром выпадала из окна). Транспорт — date-only
  `toISODate`; колонка «Истекает» — diff по полночам. `toISODateTime` исправлен
  на offset-формат ('YYYY-MM-DDTHH:mm:ssZ') для datetime-полей.
- **R2‑8 дашборд:** `license_alerts` на SQL-агрегатах (expiring — индексный
  диапазон + cap 500 + бизнес-дата; deficit — одна строка на ПО вместо дублей
  на каждую лицензию; SUM×COUNT c Having). Фронт: интервал 60 с не тикает в
  скрытой вкладке (`document.hidden`), обновление при возврате (`visibilitychange`).

**Поймано по пути:** `/api/ci/export` матчился старым маршрутом `/{ci_id}` в
не перезапущенном процессе бэка (422) — напоминание: mounted-код без --reload
требует `docker compose restart backend`; модалка в smoke ищется по
`.ant-modal-title` (скрытые модалки живут в DOM); q в smoke-проверке уникален
(searchValue модалки сохраняется); `saveCsv` — data-URL фолбэк для jsdom.

**Проверено:** pytest **224 passed**; `npm run lint` 0; `vitest` **14 passed**
(5 api + 4 useAsyncList + 3 SearchSelect + 2 apiAll); `vite build` зелёная;
`ui_smoke` admin + viewer — **ALL PASSED** (новые проверки: серверный экспорт с
name/asc, grouped-запросы, TTI топа 343 мс, журнал sort=ci_name, пикер q+page_size=20).
Задеплоено: backend перезапущен, frontend пересобран, образ актуален коду.

**Далее:** R3 «Оболочка, сессия, доставка» (gzip/immutable-кэш, redirect-back,
AsyncBoundary выше, useApp(), код-сплиттинг входного чанка, бренд/локаль),
затем R4 (a11y/тема/формы + синхронизация справочников R4‑8).

---


## Session Handoff — 2026‑10‑14: UI Раунд 2, этап R1 — «Единый слой + принуждение» — ВЫПОЛНЕН

**Goal.** Этап R1 (R1‑1…R1‑8) из `UI_IMPROVEMENT_PLAN.md` §12: все загрузки страниц
переведены на `useAsyncList`, URL‑состояние — на `useQueryState`, таблицы — на
`DataTable`, добавлены стражи (ESLint + негативный smoke + юниты).

**Что сделано (по задачам):**
- **R1‑1** `api.js`: `signal`/`timeout=20000` (AbortController, таймаут → `ApiError(0)`,
  внешняя отмена пробрасывается AbortError), `ApiError.isValidation`, 422‑массив pydantic →
  русское «Некорректные данные (поля: …)» (поле = последний строковый сегмент `loc`).
  `apiAll` принимает `signal`. **Юниты:** `src/__tests__/api.test.js` (5 тестов).
- **R1‑2** `hooks/useAsyncList.js` (реализован предыдущим потоком) + перевод ВСЕХ
  загрузчиков: CIList, ItAssets (реестр+drawer), Licenses (софт/лицензии/алерты),
  Employees (список+типы+drawer), MovementJournal, Dashboard, Topology, CICard (карточка+
  типы+модалки RelModal/InstallSwModal/MoveModal — через новый `hooks/useTypeaheadSearch.js`:
  abort предыдущего + отбрасывание устаревших ответов), MovementAct, admin/{Users,Audit,Sync,Settings},
  GlobalSearch (3 параллельных источника одним fetcher'ом), `auth.jsx` (restore сессии).
  Самописные `cancelled` (CIList/Employees/Journal/Settings-loader) удалены.
  **Юниты:** `src/__tests__/useAsyncList.test.jsx` — в т.ч. приёмка «быстрый A→B: показан B»
  и «unmount не пишет setState».
- **R1‑3** `useQueryState` расширен (§11.1): boolean (`?flag=1`) и CSV‑массивы
  (`?types=a,b`); хенд‑ролл `updateParams` удалён из Employees/MovementJournal/CIList/
  Topology. Drawer/модалка сотрудников — в URL (`?emp_id=`, `?edit_id=`, `?new=1`);
  топология — `types`/`status` массивами.
- **R1‑4** `import { Table } from 'antd'` — только в `DataTable.jsx` (проверено grep'ом):
  переведены MovementJournal, Employees (+drawer), Licenses (обе вкладки), Dashboard (3
  таблицы), CICard (5 таблиц), Sync, Users (пагинация 50), CITypes (типы+вложенные
  атрибуты), Settings (правила Zabbix), ItAssets (2 вложенные в drawer), GroupedTable.
  `DataTable`: `pagination=false` явный, `emptyText` как prop.
- **R1‑5** `eslint.config.js` + devDeps (eslint 9, @eslint/js, globals, eslint‑plugin‑react,
  react‑hooks, vitest, react‑test‑renderer, jsdom): `no-restricted-imports` (antd Table),
  `no-restricted-syntax` (`.format(`/`.toISOString(` вне `lib/format.js`; `destroyOnClose`),
  `react-hooks/rules-of-hooks`=error, `exhaustive-deps`=warn. Скрипты `npm run lint`,
  `npm run test:unit`. **CI:** шаги добавлены в `.github/workflows/ci.yml` — отдельным
  коммитом (токен без `workflow` scope не пускает его в push; см. предупреждение ниже).
  Все `.format(`‑нарушения из страниц вынесены в `lib/format.js` (`fmtTime`/`fmtStamp`/
  `toISODateTime`, `fmtDateTimeSec`).
- **R1‑6** `ui_smoke.mjs`: инжектор `smokeFails` (window.fetch‑обёртка отвечает 500 по
  пути) + лог API‑запросов `smokeReqs`; новые шаги (admin): контракт «Всего:» во всех 8
  реестрах, негативный путь (500 → ErrorState «Повторить» → восстановление), D2‑страж
  (ISO round‑trip + мусорная дата не уходит на сервер), D5‑страж (software_id в запросе
  и в URL), восстановление URL‑состояния после возвращения, D1‑страж live (временные
  software+license, инженер PATCH `***`, проверка admin‑GET, очистка в finally); viewer:
  D4‑страж (нет кнопок записи в ИТ‑Активах/лицензиях). Монтирование страниц ждётся по
  `document.title` + `.ant-pagination-total-text` (после DataTable «Всего:» есть и в
  карточке — прежний маркер стал неоднозначным).
- **R1‑7/R1‑8** CITypes: модалки на `form.submit()+onFinish` (0 unhandled rejection при
  невалидной форме), `preserve={false}` на `__options` + `options=null` для не‑select,
  мёртвый `stopPropagation` удалён.

**Побочные исправления по ходу:** `EmployeeDrawer` падал с drawer'ом в закрытом состоянии
(`employee.id` на null) — fetcher теперь guard'ит; Dashboard «Обновлено в» пишется одним
апдейтом с данными (убрана гонка second-effect, ловившая smoke); `useSettingsLoader` —
поверх useAsyncList, интерфейс (loaded/retry, D3‑гейт PUT) сохранён.

**Проверено:** `npx vite build` зелёная (входной чанк 747.84 КБ / 245.53 КБ gzip);
`npm run lint` — 0; `npm run test:unit` — **9 passed**; `make test` (docker) — exit 0
(212‑й бэкенд‑прогон зелёный, бэкенд не менялся); `ui_smoke` admin + `UI_VIEWER=1` —
**ALL PASSED** (включая новые стражи). Фронт задеплоен (docker rebuild). `history.back()`
в jsdom — no‑op, поэтому post‑back шаг проверяет повторное монтирование по тому же URL
(тот же контракт «состояние из URL»).

**НЕ пушить молча:** коммит правки `.github/workflows/ci.yml` требует PAT со `workflow`
scope (см. урок в более ранних секциях). Коды R1 пушится без него.

**Далее:** R2 «Масштаб 5000 КЕ» (SearchSelect, стриминговый CSV, серверные sort/q,
лимиты графа, часовые пояса дат лицензий R2‑7 — сейчас транспорт через `toISODateTime`
со старой семиантикой полуночи UTC).

---

## Session Handoff — 2026‑10‑14: повторный аудит (C‑1…C‑4) — **ЗАКОММИЧЕНО (`95876ef`)**

> **Точка входа для нового агента.** Находки C‑1/C‑2/C‑3b/C‑4 закоммичены (`95876ef`,
> 23 файла); домен `cmdb.ptgs.ru` — отдельным коммитом (`8d8fdd8`); UI R0 — `9a18181`;
> этот HANDOFF и UI-план — docs-коммитом. Рабочее дерево чистое.
> Полные детали по каждой находке — разделы «Повторный аудит: находка C‑N» ниже.

**Goal.** Закрыть находки повторного аудита CMDB (C‑1 — dev-секреты в проде;
C‑2 — лимитер входа за прокси и неограниченное состояние; C‑3 — кардинальность
метрик; C‑3b — рост логов контейнеров; C‑4 — dev-пароль сид‑учёток), отразить
их в документации и закоммитить/запушить.

**Current Progress.** Все перечисленные находки реализованы, проверены вживую
(docker) и закоммичены.

- **C‑1** — `app/security.py` (отклонение dev/CI-заглушек по списку и маркерам,
  `is_production()` понимает `prod`), комментарии в `docker-compose.yml`/`.env.example`,
  тесты в `tests/test_auth.py`.
- **C‑2** — новый `app/clientip.py` (`resolve_client`: XFF/X‑Real‑IP только от
  `TRUSTED_PROXIES`), `app/ratelimit.py` (`max_keys` + уборка + `sizes()`),
  `app/routers/auth.py`, гейдж `cmdb_login_limiter_keys` в `app/metrics.py`,
  `docker-compose.yml` (порт `127.0.0.1:8010`, `TRUSTED_PROXIES`,
  `LOGIN_LIMITER_MAX_KEYS`), `.env.example`, `README.md`, `infra/nginx/cmdb.conf`;
  новые `tests/test_clientip.py`, `tests/test_ratelimit.py`, +4 в `test_auth.py`.
- **C‑3** — **уже закоммичен** (`7a9b202`): белый список меток в `app/metrics.py`,
  `tests/test_metrics_cardinality.py`, устойчивость `scripts/ui_smoke.mjs`.
- **C‑3b** — якорь `x-logging` (`LOG_MAX_SIZE`/`LOG_MAX_FILES`) во всех четырёх
  compose-файлах + `.env.example`, `README.md`, `infra/README.md`.
- **C‑4** — `app/seed.py` (`resolve_seed_password`), `app/security.py`
  (`is_weak_password`, `assert_no_known_dev_passwords`), `app/main.py`,
  `app/routers/admin.py` (422 на dev-пароль), `alembic/env.py`
  (`disable_existing_loggers=False`); новый `tests/test_seed_password.py`.
- **Документация обновлена в дереве:** `HANDOFF.md`, `POST_AUDIT_IMPROVEMENT_PLAN.md`
  (журнал выполнения), `README.md`, `infra/README.md`, `.env.example`, `Makefile`,
  `.gitignore` (добавлен `cert/`).
- **Проверено 2026‑10‑14:** `make test` → **212 passed** (вместе с UI R0, см. следующий
  раздел; до R0 было 211). Стек поднят, backend/db/nginx/frontend healthy.

**Коммиты (рабочее дерево чистое):** `95876ef` — безопасность C‑1/C‑2/C‑3b/C‑4
(23 файла); `8d8fdd8` — домен `cmdb.ptgs.ru` (server_name + CORS + `cert/` в
gitignore — сами сертификаты в git не попадают); `9a18181` — UI R0; docs — этим
коммитом.

**What Worked.**
- Единый источник dev-секретов/пароля в `app/security.py`, от которого зависят
  и прод-валидация старта, и сид, и админ-API — нет расхождений «закрыли сид,
  оставили API».
- Проверка «вход клиента → ресурс» (метки, логи, ключи лимитера) как единый класс
  находок — C‑3 и C‑3b нашлись при разборе C‑2.
- Тесты: юнит-тесты для `clientip`/`ratelimit` + интеграционные через `TestClient`;
  разбор `/metrics` официальным `prometheus_client.parser`.
- `docker compose config -q` для всех четырёх вариантов + `docker inspect … LogConfig`.

**What Didn’t Work / грабли.**
- `alembic/env.py` с дефолтным `disable_existing_loggers=True` гасил логгер
  `cmdb.seed` в процессе pytest → `caplog` «не видел» предупреждений. Уже
  исправлено (`disable_existing_loggers=False`).
- `LOG_MAX_FILES` в compose-якоре требует строки (`"${…}"`), иначе YAML ломается.
- Frontend-сборка: по-прежнему нужен glibc-образ (`node:20-bookworm-slim`), не alpine.

**Next Steps (по порядку).**
1. `git diff` глазами → закоммитить (можно одним коммитом «Security: повторный
   аудит C‑1/C‑2/C‑3b/C‑4» или раздельно C‑1, C‑2, C‑3b, C‑4) и `git push origin main`.
2. **Требует решения владельца:** в незакоммиченном diff есть непрокомментированные
   правки деплой-домена — `docker-compose.yml` (`CORS_ORIGINS` c `https://cmdb.ptgs.ru`)
   и `infra/nginx/cmdb.conf` (`server_name cmdb.ptgs.ru`, было `localhost _`). Рядом
   в корне лежит игнорируемый `cert/` (`cert1.pem`, `privkey1.pem` — похоже на
   Let's Encrypt), не смонтированный в compose. Подтвердить: это осознанная
   прод-настройка (тогда задокументировать и вынести отдельным коммитом) или
   случайный артефакт (тогда убрать).
3. Прогнать UI smoke (`cd src/frontend && npm i --no-save jsdom && node scripts/ui_smoke.mjs`,
   и `UI_VIEWER=1 UI_USER=helpdesk …`) — не запускался в этой сессии.
4. Открытые пункты аудита — см. п. 20 в «Next Steps (in order)» ниже (N+1 в `get_ci`/CSV,
   `require_role(ADMIN)` на admin-GET, plaintext-секреты в `integration_setting`,
   порт-периметр frontend/9090/3001, алерт на свободное место в `/var`).
5. **UI:** готов план Раунда 2 — `UI_IMPROVEMENT_PLAN.md` §9–§16 (анализ 2026‑10‑14).
   Этап **R0 выполнен** (см. следующий раздел). Далее **R1** (единый слой +
   ESLint/smoke-стражи). Не смешивать с коммитом безопасности (п. 1).

---

## Session Handoff — 2026‑10‑14 (продолжение): UI Раунд 2, этап R0 — ВЫПОЛНЕН И ЗАКОММИЧЕН (`9a18181`)

**Goal.** Этап R0 «Остановка потери данных» из `UI_IMPROVEMENT_PLAN.md` §12 — все 6 задач
(D1…D8) закрыты, проверены и закоммичены **раздельно** с потоком безопасности:
безопасность — `95876ef`, домен `cmdb.ptgs.ru` — `8d8fdd8`, UI R0 — `9a18181` (код),
docs — коммит с этим HANDOFF и `UI_IMPROVEMENT_PLAN.md`.

**Что сделано (файлы):**
- **R0‑1 / D1 (Critical):** затирание `license_key` маской `***`. Бэкенд:
  `app/routers/assets.py::update_license` — сентинель `license_key == "***"` исключается
  из `model_dump` (паттерн `admin.py::api_token`); тест
  `test_security_block2.py::test_license_key_sentinel_patch_keeps_real_key`. Фронт:
  `pages/Licenses.jsx` — PATCH не отправляет `***`, подпись поля «(*** — не изменять…)».
- **R0‑2 / D2 (Critical):** фильтр дат журнала перемещений всегда давал 422
  (`DD.MM.YYYY` вместо ISO). Новый `src/lib/format.js` (`toISODate`/`isoOrEmpty`/
  `parseISODate`, контракт §11.1); `pages/MovementJournal.jsx` — транспорт только ISO,
  мусор в URL = пусто, показ дат через `fmtDate/fmtDateTime`; `main.jsx` — плагин
  `dayjs/plugin/customParseFormat`.
- **R0‑3 / D3 (High):** сбой GET настроек + «Сохранить» затирал бы конфигурацию пустой
  формой. `pages/admin/Settings.jsx` — новый `useSettingsLoader` (GET + cancel‑guard +
  retry): при ошибке вместо формы `ErrorState` с «Повторить», кнопка «Сохранить»
  `disabled={!loaded}` (4 карточки); карточка правил Zabbix — `ErrorState` вместо
  `message.error`.
- **R0‑4 / D4 (High):** инженеру показывалась кнопка «Удалить» актива, всегда дающая 403.
  `pages/ItAssets.jsx` — удаление только `isAdmin` (в `Licenses` уже было; расхождение
  было только тут).
- **R0‑5 / D5 (High):** фильтр колонки «ПО» в лицензиях фильтровал только текущую
  страницу. `pages/Licenses.jsx` — серверный фильтр `software_id` через `useQueryState`
  (в URL, живёт после «назад»), `Select` в панели, клиентские `filters/onFilter` и
  `slice(0,50)` удалены.
- **R0‑6 / D6, D7, D8 (Medium/Low):** `PageHeader title` у лицензий; `MovementAct.jsx`
  кладёт `e.message` вместо объекта (`ErrorState` дополнительно коэрсит строку);
  `destroyOnClose` → `destroyOnHidden` во **всех 11 вхождениях/8 файлах** (antd 5.29.3
  в lockfile — проп доступен с 5.25), включая не попавшие в план `CICard` ×3, `ItAssets`,
  `CIFormModal`.

**Проверено:** `npx vite build` — зелёная (входной чанк 746 КБ / 245 КБ gzip); `make test` —
**212 passed** (+1); `ui_smoke` admin и `UI_VIEWER=1` — **ALL PASSED** (запуск:
`NODE_OPTIONS=--experimental-vm-modules node scripts/ui_smoke.mjs` — Node 20 требует флаг);
живьём через API: ISO-диапазон `/api/movements` → 200, старый формат → 422; PATCH лицензии
инженером с `***` → реальный ключ сохранён, `purchase_qty` обновлён, ответ инженеру замаскирован;
DELETE актива инженером → 403 (кнопка скрыта). Тестовые лицензия и ПО из живой проверки удалены.

**Не сделано (осознанно):** отрицательные smoke-сценарии (500/422) и стражи контрактов —
это **R1‑5/R1‑6** (без них D1/D2 снова пройдут smoke зелёными); `page_size=500` в списке ПО —
замена на `SearchSelect` в **R2‑2**; полночный `toISOString()` в датах лицензий — **R2‑7**.

---

## UI P2 (2026‑10‑12) — информационная архитектура и фичи (Cmd+K, KPI, CSV, топология)

> **СЕССИЯ ЗАВЕРШЕНА И ЗАПУШЕНА.** Коммит `c61ca1e` (UI P2) — локально и на
> `origin/main`; всё отправлено (`9152958..c61ca1e`, 42 коммита, рабочий
> каталог чист). См. «Итоги сессии» в конце главы.

Этап P2 из `UI_IMPROVEMENT_PLAN.md`. Пять задач реализованы единым набором
правок фронтенда + бэкенд. Прогоны `ui_smoke` admin (25 проверок) и
`UI_VIEWER=1` (18 проверок) — **ALL PASSED** и на vite preview (:3011), и на
docker-frontend (:3000); `pytest` — **139 passed** (было 137).

**P2‑1: глобальный поиск (Cmd+K, запасной «/»).**
`components/GlobalSearch.jsx` — модалка (ширина 600) с debounce 300 мс.
Три параллельных запроса по 5 строк: `/api/ci`, `/api/it-assets`,
`/api/assets/software` (все поддерживают `q`) через `Promise.allSettled` —
один упавший запрос не ломает остальные секции. Навигация по стрелкам, Enter →
карточка КЕ `/ci/{id}`, ИТ-актив → `/it-assets`, ПО → `/licenses?tab=software`.
Хоткеи: Ctrl/Cmd+K и «/» (не в поле ввода) открывают модалку. Запросы к API —
только существующие `q`-фильтры реестров, никаких новых эндпоинтов.

**P2‑2: дашборд — кликабельные KPI.** `Dashboard.jsx`: карточки-ссылки
(«Всего ИТ-активов» → `/it-assets`, по статусам → `/it-assets?status=…`, по
категориям → `/it-assets?category=…`, «Проблемы с лицензиями» →
`/licenses?tab=licenses`). Авто-обновление 60 с (`setInterval` + сброс при
размонтировании) и метка «Обновлено в HH:MM:SS».

**P2‑3: карточка КЕ.** `CICard.jsx` — «быстрые действия»: копирование ID и
имени в буфер (`utils/clipboard.js`, нативный `navigator.clipboard` c
фолбэком execCommand) и ссылка «В Zabbix» (только если у КЕ есть
`zabbix_host_id`). Бэкенд: `CIDetail.zabbix_web_url` (schemas.py) вычисляется
в `get_ci` из `integration_setting['zabbix']['url']` + `zabbix_host_id` →
`{base}/zabbix.php?action=host.view&hostids[]={id}`; дефолт `None`. Тест
`test_card_zabbix_web_url`.

**P2‑4: экспорт CSV.** `utils/csv.js` — сборка CSV **с разделителем `;` и
BOM `\uFEFF`** (русский Excel) + data:`-URL` через `<a download>` (в jsdom нет
`createObjectURL`, потому не Blob). Кнопки «Экспорт CSV» в `CIList.jsx` и
`ItAssets.jsx` применяют **текущие фильтры** (q/type/status/сортировку),
файлы `cmdb_ci_YYYYMMDD_HHmm.csv` / `cmdb_it_assets_…`. Экспорт идёт по
отфильтрованным строкам текущей страницы (max 20) — сознательно (реестры
постраничные; apiAll с cap 2000 оставлен для группировки).

**P2‑5: топология** (`Topology.jsx` переписан):
- серверный фильтр **`status`** (`CIStatus(value)` в `get_graph`, 422 на
  плохой код) — валидируется в `ci.py`; тест `test_graph_status_filter`;
- **`type`** — серверный фильтр по кодам типов (белый список); оба живут в URL
  (`?types=&status=&q=`) → шерится ссылкой и тестируется из smoke через
  `goto()`;
- **поиск узла `q`** — клиентский (`qNorm` по id/имени): совпавший узел
  получает класс `ci-node-matched` (жёлтая обводка), остальные —
  `ci-node-dim` (opacity 0.25), рёбра гаснут (opacity 0.15), если ни один
  конец не совпал; счётчик «найдено: N»;
- **легенда рёбер** — `EDGE_TYPE_META` в `status.js` (5 типов связей с
  подписями), выводится рядом с легендой узлов;
- **полный экран** — `requestFullscreen` на контейнере + кнопка «Назад к
  обычному виду» (детект `fullscreenchange`), фолбэк для Safari (webkit);
- `ReactFlowProvider` + AutoFit (`fitView` с новой раскладкой) при смене
  фильтров; бейдж «построение: N мс» сохранён.

**Технические находки smoke-харнесса (важно для P3, не повторять):**
1. **antd Modal рендерит контент в портал на `document.body`** — проверки
   содержания модалки в smoke идут по селекторам `doc`, а не `text()` корня.
2. **antd Input с `prefix` кладёт className на обёртку
   `ant-input-affix-wrapper`** — маркер для поиска ставится через
   `classNames={{ input: 'global-search-input' }}`.
3. **rc-motion в jsdom зависaет на leave-анимации** (нет `transitionend`) —
   у Modal глобального поиска `transitionName=""`/`maskTransitionName=""`
   (мгновенное открытие/закрытие — для Cmd+K это и лучше UX).
4. **`setInput` (сырой сеттер value + input event) для очистки полей
   ненадёжен** — очистка в smoke идёт детерминированными путями: кнопка
   «Сброс» в реестре (сам вызывает `setQInput('')`) и навигация `goto()` на
   URL без `q` в топологии (q-sync эффект сбрасывает `qInput`).
5. **`el.focus()` перед установкой значения в `setInput`** стабилизирует
   управляемые поля (react-restore гонялся с DOM без фокуса).

**Изменение dev-данных:** сид-цепочка графа (Portal App, Заказчикам-ИС)
вычищена из dev-БД — остались только импортированные из Zabbix КЕ (id 22–61,
39 шт). Smoke ищет «mto» (WiFi-Ubnt-MTO/UMTO, MTO 3253ci — стабильно в БД);
сортировка по имени в реестре → первая строка `a-pc-03` (needle `a-pc`);
«В Zabbix» ожидается на `Zabbix server` (host 10084) и mto-узлах.

**Файлы:** `components/GlobalSearch.jsx`, `utils/csv.js`, `utils/clipboard.js`,
`pages/Dashboard.jsx`, `pages/Topology.jsx`, `pages/CICard.jsx`,
`pages/CIList.jsx`, `pages/ItAssets.jsx`, `status.js` (EDGE_TYPE_META),
`index.css`, `AppLayout.jsx` (кнопка «Поиск» + kbd-подсказка); бэкенд —
`routers/ci.py` (`status` в `get_graph`, `zabbix_web_url`), `schemas.py`;
тесты — `tests/test_ci.py` (+2), smoke — `scripts/ui_smoke.mjs` (3b/3c/4d/6b/8b/9c).

---

### Итоги сессии P2 (финальный статус)

**Готово и проверено:**
- Все 5 задач P2 — реализованы, smoke admin (25 проверок) + `UI_VIEWER=1`
  (18) — **ALL PASSED** на vite preview (:3011) и docker-frontend (:3000,
  образ пересобран); `pytest` — **139 passed** (exit 0).
- Доки обновлены: `UI_IMPROVEMENT_PLAN.md` (P2 → «выполнено»), эта глава
  HANDOFF; README правок не требовал.
- **Push выполнен** (`git -c credential.helper= push …`): `9152958..c61ca1e`,
  все 42 локальных коммита теперь на `origin/main` (GitHub, `ze0ns/SDWork-`).

**Токены/доступ (важно для будущих пушей):**
- Push прошёл токеном со scopes `repo + workflow`, переданным пользователем
  ВРУЧНУЮ на эту команду; на диск он НЕ записан.
- В `~/.my-credentials` хранится СТАРЫЙ PAT **без** scope `workflow`. Пока
  коммиты не трогают `.github/workflows/*`, он пушит нормально; как только
  в историю попадёт правка workflow-файла — push снова упадёт с
  «Personal Access Token … without workflow scope». Тогда: обновить
  сохранённый токен (scopes `repo` + `workflow`) или передать токен на
  одноразовую команду `git -c credential.helper= push https://x-access-token:<TOKEN>@github.com/ze0ns/SDWork-.git main`.
- SSH-ключей нет, `gh` CLI не установлен; remote — HTTPS.

**Что не сработало в ходе отладки (не повторять):**
1. `setInput(el, '')` (сырой сеттер value + `input` event) для ОЧИСТКИ
   antd-полей в jsdom ненадёжен (react value-tracker гонялся с DOM; в одном
   прогоне не сработало 10 с подряд). Решение: очистка детерминированными
   путями — кнопка «Сброс» (реестр) и `goto()` на URL без `q` (топология).
   Для УСТАНОВКИ значений `setInput` работает стабильно с `el.focus()`
   перед установкой — focus() обязателен.
2. Клик по иконке очистки antd (`allowClear`) из smoke НЕ вызывает
   `onChange('')` корректно (rc-input кликает span без value) — не
   использовать как способ очистки.
3. rc-motion в jsdom зависает на leave-анимации (`transitionend` не
   приходит) → у Modal глобального поиска `transitionName=""` +
   `maskTransitionName=""` (мгновенно; для Cmd+K это даже лучше).
4. antd Modal рендерит контент в портал `document.body` — проверки модалки —
   по селекторам `doc`, не `text()` корня.
5. antd Input с `prefix` кладёт className на `ant-input-affix-wrapper` —
   маркер поля через `classNames={{ input }}`.
6. `pkill -f "[v]ite preview --port 3011"` выполнять ОТДЕЛЬНОЙ командой от
   старта preview (иначе pkill убивает собственную bash-команду).

**Дальше по плану:** P3 (a11y/aria+keyboard, тёмная тема, валидация форм,
единые форматы дат, адаптивность) и пост-аудит A–F — по указанию
пользователя. Исходник задач — `UI_IMPROVEMENT_PLAN.md`, разделы «Этап P3»
и 6. Метрики приёмки (Lighthouse a11y ≥ 90 на Login/CIList).

---

## UI P1 (2026‑10‑12) — скорость и отзывчивость (этап P1‑1/P1‑2 + harness)

**P1‑1: route-level code-splitting.** `App.jsx` переведён на `React.lazy` +
`Suspense` для всех 12 страниц; `AppLayout`/обвязка остаются в основном бандле.
**P1‑2: без `manualChunks`** — чанки дробит сам Rollup по динамическим импортам
маршрутов (ручное дробление давало «Circular chunk» → TDZ и отвергнуто).
В `vite.config.js` добавлен `preview.proxy` (тот же `/api` → `localhost:8010`)
для локального прогона smoke без пересборки docker-образа.

**Замеры сборки:** entry `index-*.js` = 670 KB (220 KB gzip) против прежних
1.64 MB (522 KB gzip) → **−58%**. Topology — отдельный чанк 228 KB (75.5 KB
gzip), на дашборд не грузится.

**Harness `ui_smoke.mjs` переписан** (jsdom не умеет `<script type="module">`):
- граф чанков исполняется через `vm.SourceTextModule` в контексте
  `dom.getInternalVMContext()`, исходники тянутся по HTTP (`cmdbchunk:`-схема);
- критично: **V8 не вычисляет модуль, возвращённый `importModuleDynamically`**
  (статус остаётся `linked`) → в `importModuleDynamically` вызываем
  `module.evaluate()`, иначе TDZ (`Cannot access 'B' before initialization`)
  в общих чанках (Login → `index-*.js`);
- загрузка субресурсов: jsdom 29 (без `ResourceLoader`) — включили
  `resources + requestInterceptor`: CSS отвечает пустым `Response`. Без этого
  Vite-хелпер `__vitePreload` вечно ждал `<link rel=stylesheet>` чанка
  Topology (`@xyflow/react/dist/style.css`) и переход на маршрут «зависал»
  (React в transition продолжает показывать старую страницу);
- запуск: `node --experimental-vm-modules scripts/ui_smoke.mjs`, добавлен
  npm-скрипт `npm run smoke` (README обновлён).

**Прогоны против split-сборки: admin — ALL PASSED (17 проверок),**
`UI_VIEWER=1` **— ALL PASSED (11 проверок)**; топология — 38 узлов.

**P1‑3…P1‑6 (этот же день):**
- **P1‑3:** `components/DataTable.jsx` (общая таблица реестров): при первой
  загрузке вместо таблицы — скелетон `Skeleton` (фиксированный блок, CLS→0);
  фолбэк `Suspense` в `App.jsx` заменён на `PageSkeleton` (заголовок + блок).
- **P1‑5:** `DataTable` по умолчанию даёт `scroll={{x:'max-content'}}`,
  `showTotal: «Всего: N»`, `showSizeChanger`; плотность по страницам.
- **P1‑4 (серверная сортировка):** бэкенд — `sort`/`order` (белый список
  колонок + стабильный вторичный ключ `id`) в `list_cis` (name/status/
  ci_type_id/managed_by/created_at/updated_at) и `list_assets` (name/
  asset_code/category/status/cost/owner/created_at); фронт — `sorter: true`
  + `sortOrder` в колонках CIList/ItAssets, клик по заголовку пишет
  `sort`/`order` в URL. Тесты `test_list_sort` в `test_ci.py`/`test_it_assets.py`.
- **P1‑6:** хук `useDebouncedValue` (250 мс) + `utils/highlight.jsx`
  (подсветка `<mark class="search-hit">`). CIList/ItAssets — поиск без кнопки
  «Найти», подсветка в name/IP/OS и name/инв.№; Audit — текстовые фильтры
  с debounce, селекты/ID применяются мгновенно. Кнопка «Найти» из форм убрана.
- **Smoke расширен:** сортировка кликом по заголовку (?sort=name), поиск
  с debounce и `<mark>`, очистка поиска; showTotal в реестре и ИТ-Активах.
  Прогоны admin + `UI_VIEWER=1` против локальной сборки и docker (:3000) —
  **ALL PASSED**. Полный pytest-набор зелёный.

**Дальше по плану:** P2 (Cmd+K, кликабельные KPI, экспорт CSV, фильтры/
легенда топологии) и P3 (a11y, тёмная тема, валидация форм, адаптивность).

---

## UI P0 (2026‑10‑12) — дефекты и единообразие интерфейса

Реализован этап **P0** из `UI_IMPROVEMENT_PLAN.md` (TDD-сборка + UI smoke).

**Новые общие артефакты фронтенда:**
`components/PageHeader.jsx` (breadcrumbs + заголовок + действия),
`components/ErrorState.jsx` (единая ошибка + «Повторить»),
`components/AsyncBoundary.jsx` (ErrorBoundary + Suspense),
`hooks/useDocumentTitle.js`, `hooks/useQueryState.js` (фильтры/пагинация в URL).

**Исправления:**
- `ItAssets.jsx` (Drawer): «Тип» печатал сырой `type_code`, «Статус» КЕ — сырой enum с
  захардкоженным цветом → переведено на имена типов (`/api/ci/types`) и `STATUS_META`;
  в AttachSelect label больше не показывает `undefined`.
- Шапка (`AppLayout.jsx`): убрано дублирование «Выход/Выйти» → аватар + имя + роль в
  едином dropdown с пунктом «Выйти»; страницы обёрнуты в `AsyncBoundary` (белого экрана
  при ошибке рендера больше нет), boundary сбрасывается по смене маршрута.
- Ошибки списков `/cards` сведены к `ErrorState` (был разнобой Alert / inline-div /
  message).
- `document.title` теперь отражает страницу (хук `useDocumentTitle`).
- URL-состояние: `ItAssets` (q/status/category/grouped/page), `Licenses`
  (tab/page/onlyExpiring), `Audit` (action/username/entity_type/entity_id/page) — «назад»
  из карточки сохраняет фильтр/страницу.

**UI smoke** расширен: breadcrumbs и `document.title` для реестра КЕ, карточки КЕ и
ИТ-Активов. Прогоны admin и `UI_VIEWER=1` — **ALL PASSED**.

---

## Latest Fix (2026‑10‑12) — Zabbix sync «412 Precondition Failed»

> Separate small fix on top of the IT‑Assets session below.

**Symptom:** manual «Импорт узлов Zabbix» failed with
`{"status":"error","message":"412 Client Error: Precondition Failed for url: https://zabbix.ptgs.ru/zabbix/api_jsonrpc.php"}`.

**Root cause:** the saved `url` used **`http://`**. Zabbix answers the http request with a
**301 → https**, `requests` follows a 301 by changing the method **POST → GET**, and the Zabbix
API rejects GET on `api_jsonrpc.php` with **412**. (pyzabbix's own comment: "getting a 412
means the headers are not in the list of allowed headers" — here it's the redirect's method
downgrade.) Token and access were fine: `host.get` over HTTPS returned 40 hosts.

**Fix:** `normalize_url()` in `integrations/zabbix.py` forces the scheme to `https://`
(strips trailing `/`, prepends `https://` when missing); used both in `_client_factory()` and
in `PUT /api/admin/integrations/zabbix` (so the stored value is canonical). UI URL field gained
the hint "Только HTTPS…". The dev setting was migrated `http://zabbix.ptgs.ru/zabbix/` →
`https://zabbix.ptgs.ru/zabbix` (token preserved).

**Verify:** `Zabbix API version: 7.4.11`, `host.get count: 40`, then
`sync_hosts` → `{status: success, processed: 40, created: 38, updated: 0}` (2 disabled hosts
skipped). Tests **135 passed** (`test_zabbix_normalize_url_forces_https`; asset settings test
now expects `https://`).

---

## Feature (2026‑10‑12) — группировка по типу в реестрах КЕ и ИТ‑активов

Both lists gained a **«Группировать …»** toggle (`Switch`). When on, rows are fetched across
all pages (`apiAll()` in `src/frontend/src/api.js`, cap 2000, warning if truncated) and shown
as **collapsible sections by type**: КЕ → `ci_type_id` (name from `/api/ci/types`),
ИТ‑активы → `category` (label from `ASSET_CATEGORY_LABELS`). Shared component
`src/frontend/src/components/GroupedTable.jsx` (per-group header with count Tag, pagination
hidden). The now-redundant type/category column is dropped in grouped mode.
UI smoke extended (admin + viewer) with «реестр КЕ — группировка по типу» and
«ИТ‑Активы — реестр и группировка по категории» — **ALL PASSED**.

---

## Latest Session Handoff (2026‑10‑09) — IT Assets, Zabbix mapping, Dashboard

> 📌 **Историческая запись (более свежее состояние — глава «UI P2» вверху).**
> Git head на момент этой записи: `26afb6c` — давно устарело (текущий head
> см. в начале файла); «NOT pushed» больше не актуально — всё запушено 2026‑10‑12.

> Read this block first. The detailed per‑stage history follows below in "Current Progress".
> Current git head: **`26afb6c`** (local `main`, NOT pushed). Working tree clean.

### Goal of this session
Iterative enhancements to the CMDB after the security blocks, driven by user requests:
1. Add an **ИТ-Актив (IT Asset / ITAM)** object that groups CIs and Software.
2. Add **сопоставление данных из Zabbix: «узел сети (host) → ИТ‑Актив»**.
3. Change the **dashboard summary to be by IT assets** instead of CIs.

### Current Progress — all three delivered, committed, tested
- **ИТ‑Активы** (commit `6038ef4`): entity‑container `it_asset` + m2m `it_asset_ci` / `it_asset_software`.
  Fields: `name`, `asset_code` (unique), `category` (equipment/service/purchase/other),
  `description`, `owner`, `status` (`ItAssetStatus`: planned/in_use/retired), `purchase_date`,
  `cost` Numeric(12,2). Migration `9a4f2c1d7b3e`. API `/api/it-assets` (read = all roles;
  write = admin/engineer; delete = admin). UI page `/it-assets` + menu item.
- **Zabbix «узел сети → ИТ‑Актив»** (commit `fcb1e73`): rule table `zabbix_asset_mapping`
  (`pattern` glob mask `*`/`?` or case‑insensitive substring, `asset_id` FK CASCADE, `comment`;
  unique pattern+asset). Migration `4f8e2a6c1d7b` (current alembic head). `sync_hosts` applies
  rules after import (`host_matches` + `_apply_asset_mappings`, no N+1) → auto‑links matching
  hosts' CIs to the asset via `it_asset_ci`; returns `mapped`; writes «сопоставлено узлов: N»
  to `sync_run.message`. `GET /api/it-assets/{id}` returns per‑CI `zabbix` block
  (`host_id`, `status`, `groups`, `problems` = active High/Disaster, `highest_severity`;
  schemas `AssetCIRef`/`ZabbixNodeOut`). Admin CRUD
  `GET/POST/DELETE /api/admin/integrations/zabbix/mappings` (write = admin only; 409 dup,
  404 no asset; audit entity_type=`zabbix_mapping`). UI: card "Сопоставление «узел сети →
  ИТ‑Актив»" in Настройки→Zabbix; Zabbix column in the asset drawer CI table.
- **Dashboard by IT assets** (commit `26afb6c`): `GET /api/dashboard` gains `asset_total`,
  `asset_by_status`, `asset_by_category` (CI fields kept for backward compat). Main cards now
  "Всего ИТ‑активов" (category tags) and "ИТ‑активы по статусам жизненного цикла"; license and
  Zabbix alarm blocks unchanged; "КЕ в реестре: N" as secondary line. Asset labels centralized
  in `src/frontend/src/status.js` (`ASSET_STATUS_META`, `ASSET_CATEGORY_LABELS`).

### What Worked
- **TDD + focused verification**: added tests first, then implementation; `133 passed`
  (was 114, then 128 after IT Assets, +5 for mapping; dashboard test extended in place).
- **Migrations applied to dev DB with pre‑dump backups**:
  `backups/cmdb_cmdb_db_pre_it_assets_20261009.sql.gz`,
  `backups/cmdb_cmdb_db_pre_zabbix_mapping_20261009.sql.gz`.
- **UI smoke** in both roles passed after each frontend change
  (`node scripts/ui_smoke.mjs`, and `UI_VIEWER=1`), all titles updated to new ones.
- **Live end‑to‑end check of the mapping**: created a real rule via API, ran `sync_hosts`
  with a stub client inside the `backend` container → `mapped: 1`, asset card showed
  `highest_severity: high`, audit row `zabbix_mapping CREATE`. Test data fully cleaned up
  (asset/rule/CI/alarm deleted, Zabbix `api_token` reset to "").
- **Password anomaly resolved**: dev logins admin/engineer/helpdesk had drifted from the
  documented dev password; reset all three to `cmdb-dev-pass`.
- `api.js` has no `params` option → build query strings explicitly (e.g. `/api/ci?page_size=200`).
- Project has **no eslint config** → verify frontend with `npx vite build`, not `npx eslint`.

### What Didn't Work / Pitfalls (don't repeat)
- **`_asset_cis_zabbix` first draft** used an accidental walrus and referenced `db` out of
  scope; fix = pass `db: DbSession` as a parameter. Watch for this pattern.
- **Parallel submit inside `Space.Compact`** in antd needs the JSX `<Space.Compact>` wrapper;
  plain `Space` renders vertically — mapping card add‑form uses `Space.Compact block`.
- **`pytest -q | grep passed`** produced no output in this shell; use
  `... pytest 2>&1 | tail -3` to read the "N passed" line.
- Do **not** assume dev DB is empty of user data: the user created a real asset via the UI
  (`it_asset` id=3 «РМ - Долженко Н.А,», 13:35). Only clean up data you created yourself.
- Enum convention (learned earlier, still relevant): PG enums are created from the **member
  NAMES** (`PLANNED/IN_USE/RETIRED`, `HIGH/DISASTER`), while the API returns **lowercase**
  values. Match this when writing migrations/SQL.

### Next Steps
1. **Push** the local commits when the user wants: `b45e8a1` (post‑audit plan), `576d8ab`
   (README rewrite), `6038ef4` (IT Assets), `fcb1e73` (Zabbix mapping), `26afb6c` (dashboard).
   Nothing is pushed yet.
2. **POST_AUDIT_IMPROVEMENT_PLAN.md (A–F)** is not started — awaits user direction.
3. Open post‑audit security findings for future work: **C1** backend 8010 exposed bypassing
   TLS; **C2** frontend 3000 over HTTP; **C3** Grafana/Prometheus unprotected; **M1** JWT in
   localStorage; **M2** in‑memory rate limiter; **M3** scheduler in every instance; **M4**
   CSV import N+1; **M5** `CI.name` not unique → import dedup unreliable; **M6**
   postgres‑exporter DSN uses `cmdb_pass`.
4. If more Zabbix↔asset work is requested: consider showing the asset name on the Zabbix
   alarm dashboard rows, and/or an "unmapped hosts" view.

### Key environment facts (unchanged)
- Backend UI/api on **host port 8010** (container 8000); nginx TLS on 80/443; frontend 3000.
- Commands: tests `docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests pytest`;
  migrate `docker compose run --rm backend alembic upgrade head`;
  backend reload after edits `docker compose restart backend` (bind‑mount `./src/backend`);
  frontend `docker compose build frontend && docker compose up -d frontend`;
  UI smoke `cd src/frontend && node scripts/ui_smoke.mjs` (`UI_VIEWER=1` for helpdesk).
- Dev creds: `cmdb_app`/`cmdb-app-dev-pass` (runtime), `cmdb_user`/`cmdb_pass` (migrations),
  UI logins admin/engineer/helpdesk with `cmdb-dev-pass`,
  `DATA_ENCRYPTION_KEY=dev-data-key-change-me-0123456789abcdef`.

---

## Current Progress (as of 2026‑10‑09, commit `11ea0ad`)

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
   - `e94b05a` HANDOFF: восстановлен `TZ_CMDB_Portal.txt` (был пустой, 0 байт — теперь 77 абзацев из docx)
   - `b076024` **Stage 6**: топология (React Flow+dagre), CRUD КЕ/ПО/лицензий в UI, «Лицензии и ПО», админ-раздел, ролевое меню, CSV-импорт
   - `606c1ee` **Stage 7**: автотесты backend (pytest + TestClient, 69 тестов, изолированная `cmdb_test`, покрытие ~85%)
   - `051caf5` **Stage 8**: CI/CD (GH Actions + GitLab), внутренний УЦ (TLS), бэкапы PostgreSQL (30 дн.), мониторинг Prometheus/Grafana, `/metrics`, Makefile, README
   - `5d9057f` **Security remediation plan** (`SECURITY_REMEDIATION_PLAN.md`): 20 находок аудита, 5 блоков исправлений
   - `06f5822` **Security Block 1**: dev-заголовок `X-Username` выключен по умолчанию, RBAC на sync-триггерах, LDAP-escape, rate-limit входа, прод-валидация конфигурации
   - `73625ab` **Security Block 2**: append-only `audit_log`, least-privilege роль `cmdb_app`, исключение/маскирование/шифрование секретов, TLS-валидация LDAP/AD, шифрованные бэкапы
   - `07f704c` Docs: план — Блок 2 отмечен выполненным
   - `02500e2` **Security Block 3**: N+1 в license-запросах, типизация `assign_software`, обработчики 409/422, пул соединений, индексы производительности, sync pre-fetch + advisory lock, уважение `default_type_code`
   - `651fa97` **Security Block 4**: non-root backend, `npm ci` (glibc-база, фикс npm#4828), nginx security-заголовки/лимиты/таймауты, healthcheck+restart+лимиты, креды через env
   - `3fa0185` Docs: план — Блок 4 отмечен выполненным
   - `30bfd79` **Security Block 5** (code/CI): RBAC-матрица (12 тестов), `pip-audit`+`npm audit --omit=dev` в CI, react-router-dom 6→7 (2 CVE), фикс дефолта login в viewer UI smoke. В отдельном коммите — доки/план ниже
   - `11ea0ad` Docs: Блок 5 отмечен выполненным (план/HANDOFF/infra-README)
4. **Infra baseline**:
   - `docker-compose.yml` – `backend` (**host port 8010** → container 8000; bind-mount `./src/backend:/app`), `nginx` (**80→443 TLS-терминатор**, см. `infra/nginx/cmdb.conf`), `frontend` (3000), `db` (postgres:16-alpine, `cmdb_user`/`cmdb_pass`/`cmdb_db`, volume `pgdata`).
   - `src/backend/requirements.txt` – fastapi, uvicorn[standard], sqlalchemy, alembic, **psycopg[binary]**, pydantic, pyzabbix, ldap3, **apscheduler**, **PyJWT**, python-dotenv, **prometheus-client**; `requirements-dev.txt` – pytest/httpx/pytest-cov (только образ-цель `test`).
   - `src/backend/tests/` – автотесты (Этап 7): `conftest.py` (изолированная `cmdb_test`, очистка+сид), `fakes.py`, `test_*.py`.
   - `docker-compose.test.yml` – override-файл с сервисом `tests` (не запускается при обычном `up`).
   - `src/frontend/` – SPA React + Ant Design (Vite), сборка в Docker, nginx-прокси `/api` (см. Этап 5).
5. **ИТ-Активы** (реализовано 2026-10-09): сущность-контейнер `it_asset` + связи m2m
   `it_asset_ci`/`it_asset_software`. Реестр `/it-assets` в UI, CRUD + привязка КЕ/ПО,
   RBAC (запись — admin/engineer, удаление — admin), события в append-only аудит.
   Миграция `9a4f2c1d7b3e`, 14 новых автотестов.
6. **Сопоставление «узел сети Zabbix → ИТ-Актив»** (реализовано 2026-10-09): таблица
   правил `zabbix_asset_mapping` (маска/подстрока имени узла → актив), авто-привязка
   КЕ к активу при каждой `sync_hosts`, витрина Zabbix-данных (узел/группы/аварии)
   в карточке актива, CRUD правил в «Настройки → Zabbix». Миграция `4f8e2a6c1d7b`,
   5 автотестов. Полный набор — **133 passed**.

### ИТ-Активы (2026‑10‑09)
- **Концепция** (по решению пользователя): «актив» — самостоятельный объект
  (оборудование/сервис/закупка), в состав которого через m2m входят несколько
  КЕ (`ci`) и позиций ПО (`software`); junction-таблицы `it_asset_ci`,
  `it_asset_software` (unique, FK CASCADE). Отклонены: полиморфный актив,
  реестр-представление, наследование от общего asset.
- **Поля `it_asset`**: `name`, `asset_code` (unique), `category`
  (equipment/service/purchase/other), `description`, `owner`, `status`
  (planned/in_use/retired — enum по конвенции из имён членов), `purchase_date`,
  `cost` (Numeric(12,2)), `created_at`/`updated_at`.
- **API** `/api/it-assets`: список с постраничной выдачей + `q`/`status`/`category`;
  GET/POST/PATCH/DELETE (удаление — только admin); `POST/DELETE /{id}/cis` и
  `/{id}/software` — включение/исключение состава (409 при дубликате). События
  `create/update/delete/mapping` пишутся в `audit_log` (entity_type=`it_asset`).
- **Схема**: миграция `9a4f2c1d7b3e` (3 таблицы + enum + индексы; права роли
  `cmdb_app` — через ALTER DEFAULT PRIVILEGES из Блока 2, отдельные GRANT не нужны).
- **UI**: пункт меню «ИТ-Активы» → таблица-реестр (поиск/фильтры/пагинация),
  модалка создания/редактирования, drawer состава (привязанные КЕ и ПО,
  включение/исключение для admin/engineer). Для viewer — read-only.
- **Тесты**: `tests/test_it_assets.py` (14 кейсов: CRUD, дубликаты кодов,
  RBAC-матрица, 409/422, m2m привязки, каскадное удаление связей, фильтры,
  аудит). Полный набор — **128 passed**. UI smoke admin/viewer — ALL PASSED.
- **Применено в dev-БД**: `pg_dump` бэкап (`backups/cmdb_cmdb_db_pre_it_assets_20261009.sql.gz`),
  `alembic upgrade head` → `9a4f2c1d7b3e`. Live-проверка: актив «Сервис заказов»
  (INV-1001) с составом: КЕ `Portal App` (#20) + ПО `Apache HTTP Server` (#6).
- **Замечание**: локальный пароль `admin` в dev-БД перестал совпадать с
  `cmdb-dev-pass` (в журнале: успешный вход 12:01, с 12:36 — ошибки пароля;
  вероятно, сменён через UI после 12:01). Для продолжения работы dev-пароли
  admin/engineer/helpdesk сброшены на задокументированный `cmdb-dev-pass`.

### Сопоставление «узел сети Zabbix → ИТ-Актив» (2026‑10‑09)
- **Концепция** (по решению пользователя): правило «маска имени узла (host
  Zabbix) → ИТ-Актив»; при каждой синхронизации Zabbix совпавшие узлы сети
  автоматически привязываются к активу через m2m `it_asset_ci`, а карточка
  актива показывает данные узла из Zabbix и его критичные аварии.
- **Схема**: таблица `zabbix_asset_mapping`: `pattern` (глоб-маска с `*`/`?`
  по полному имени либо подстрока без учёта регистра), `asset_id` (FK CASCADE),
  `comment`, `created_at`; unique(`pattern`,`asset_id`). Миграция
  `4f8e2a6c1d7b` (down_revision `9a4f2c1d7b3e`).
- **Sync** (`app/integrations/zabbix.py`): `host_matches()` — сопоставление
  маска/подстрока; `_apply_asset_mappings()` — после импорта узлов (flush, затем
  правила и текущие связи загружаются одним запросом, без N+1). Итог
  `sync_hosts` включает `mapped`; в `sync_run.message` пишется
  «сопоставлено узлов: N». Применяется и при ручном, и при плановом запуске.
- **API**: `GET/POST /api/admin/integrations/zabbix/mappings`,
  `DELETE /api/admin/integrations/zabbix/mappings/{id}` (запись — только admin;
  409 дубликат правила, 404 нет актива/правила); аудит `create/delete`
  entity_type=`zabbix_mapping`. `GET /api/it-assets/{id}`: у каждой КЕ блок
  `zabbix` (схемы `AssetCIRef`/`ZabbixNodeOut`): `host_id`, `status`, `groups`,
  `problems` (счётчик аварий High/Disaster в состоянии PROBLEM),
  `highest_severity`; у КЕ без узла — `zabbix: null`.
- **UI**: «Администрирование → Настройки» — карточка «Сопоставление „узел сети →
  ИТ-Актив“» (таблица правил + добавление: маска/актив/комментарий, удаление с
  Popconfirm; управление только для admin). Drawer актива — колонка Zabbix в
  таблице КЕ (номер узла, группы, аварии: красный тег при `problems > 0`).
- **Тесты**: +5 — `test_integrations.py` (авто-привязка по маске и по подстроке,
  идемпотентность повторного sync), `test_it_assets.py` (CRUD правил с RBAC,
  витрина Zabbix с аварией High, отсутствие блока у локальной КЕ). Полный набор
  — **133 passed**; UI smoke admin/viewer — ALL PASSED.
- **Применено в dev-БД**: бэкап `backups/cmdb_cmdb_db_pre_zabbix_mapping_20261009.sql.gz`,
  `alembic upgrade head` → `4f8e2a6c1d7b`. Live-проверка: правило `test-host-*`,
  sync заглушкой → `mapped: 1`, карточка актива отдаёт узел/группы/аварию
  `highest_severity: high`, запись `zabbix_mapping CREATE` в аудите; тестовые
  данные (актив/правило/КЕ/авария) после проверки удалены, токен Zabbix
  возвращён в пустое значение.

### Дашборд: сводка по ИТ-активам (2026‑10‑09)
- **Сводка дашборда переведена на ИТ-активы** (по запросу пользователя):
  верхние блоки — «Всего ИТ-активов» (всего + теги по категориям) и
  «ИТ-активы по статусам жизненного цикла» (planned/in_use/retired). Блоки
  «Проблемы с лицензиями» и «Zabbix: критичные алармы» сохранены. Для справки
  в карточке активов оставлена строка «КЕ в реестре: N».
- **API** `GET /api/dashboard` дополнен полями `asset_total`,
  `asset_by_status` (planned/in_use/retired), `asset_by_category`
  (список {category, count}); поля по КЕ (`ci_total`/`ci_by_status`/`ci_by_type`)
  сохранены для обратной совместимости.
- **UI**: метки/цвета активов вынесены в `src/status.js`
  (`ASSET_STATUS_META`, `ASSET_CATEGORY_LABELS`), `ItAssets.jsx` использует их
  вместо локальных констант. `Dashboard.jsx` строит сводку по активам.
- **Тесты/smoke**: `test_dashboard.py` дополнен проверками агрегатов по активам;
  `ui_smoke.mjs` ищет новые заголовки («Всего ИТ-активов», «ИТ-активы по
  статусам»). Полный набор — **133 passed**; UI smoke admin/viewer — ALL PASSED.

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

### Этап 6 завершён (2026‑10‑08, коммит `b076024`)
- **Топология** `src/frontend/src/pages/Topology.jsx` (`/topology`, ТЗ 4.6): React Flow 12 (`@xyflow/react`) + `@dagrejs/dagre` (слойная раскладка TB: Бизнес-сервис → ПО → Сервер → Сетевое устройство), собственный узел `CiNode` (цвет рамки по типу КЕ из `GRAPH_TYPE_META`, точка статуса), рёбра с меткой `rel_type` и стрелками, легенда, бейдж «построение: N мс (норма ≤ 1500 мс)», MiniMap/Controls, клик по узлу → карточка КЕ. В dev: 5 узлов / 3 ребра, 6.5 мс.
- **CRUD КЕ**: `src/components/CIFormModal.jsx` — создание/редактирование с **динамическими атрибутами** (рендер по `field_type` из конструктора: string/integer/boolean/select, сброс `attributes` при смене типа); кнопки «Создать КЕ» в реестре (canWrite), «Редактировать»/«Удалить» (admin) в карточке; создание связей (модалка: направление входящая/исходящая, поиск КЕ `q`, `rel_type` AutoComplete), удаление связей; установка/снятие ПО на КЕ с привязкой лицензии (утилизация, ТЗ 4.5).
- **«Лицензии и ПО»** `/licenses` (ТЗ 4.5/6.5): карточка «Проблемы с лицензиями» (дефицит + экспирация ≤30 дн. из `/api/assets/licenses/alerts`), вкладка лицензий (куплено/назначено/доступно, прогресс-цвет, дата окончания с отсчётом дней, фильтр «истекающие ≤30 дн.») + вкладка справочника ПО; CRUD обеих сущностей (создание/правка — engineer+, удаление — admin).
- **Админ-раздел** `/admin/*` (маршруты обёрнуты `AdminRoute` → редирект на `/` для не-админов):
  - `Users.jsx` — пользователи: список, создание, PATCH (роль/доступ/пароль; сообщения 422 самоблокировки отображаются);
  - `CITypes.jsx` — конструктор типов КЕ и атрибутов (ТЗ 4.2): раскрытие строки → таблица атрибутов, CRUD типов/атрибутов (`field_type`, required, sort, значения select через запятую → `options.values`);
  - `Settings.jsx` — три карточки GET/PUT: Zabbix, AD (server/base_dn/bind/sync_hour/stale_days/page_size), Аутентификация (auth_mode, ldap_*, default_role, allow_dev_header); секреты приходят маскированные `***` и уходят обратно без изменений;
  - `Sync.jsx` — ручные запуски (Zabbix узлы/аварии, AD), **импорт CSV** (файл читается в браузере → `POST /api/admin/import {kind, content}`), журнал `sync-runs`, уведомления (прочитано/нет);
  - `Audit.jsx` — журнал аудита: фильтры (action/username/entity_type/entity_id), старое → новое, пагинация.
- **Backend**: `POST /api/admin/import` в `admin.py` (ТЗ 6.5 «ручной импорт файлов», только ADMIN, без новых зависимостей — CSV в JSON-теле): kind `ci|software`, upsert по name, конверсия типов атрибутов (integer/boolean), `_validate_attributes`, построчные ошибки (`строка N: …`), итог пишется в `sync_run` (`import_ci`/`import_software`) и аудит (`entity_type=import`).
- **Ролевое разграничение (ТЗ 5)**: `auth.jsx` отдаёт `isAdmin`/`canWrite`; `AppLayout` — группа «Администрирование» (5 пунктов) видна только admin; кнопки записи скрыты у viewer; бэкенд-права — как раньше (`require_role`).
- **Seed**: демо-цепочка графа (идемпотентно): КЕ «Заказчикам-ИС» (business_service), «Portal App» (software) + связи `uses`/`runs_on`/`connected_to` до srv-app-01/sw-core-01. Из dev-БД удалены мусорные дубли от smoke-тестов (`rbac-test-ci`, дубли `srv-app-01`/`sw-core-01`), авария перенесена на id=3.
- **UI smoke расширен** (`ui_smoke.mjs`): admin-режим — 14 проверок (карточка-кнопки, топология с узлами React Flow, лицензии/столбцы/вкладки, админ-раздел, 5 админ-страниц); режим `UI_VIEWER=1 UI_USER=helpdesk` — read-only (нет кнопок записи и админ-меню, `/admin/*` → дашборд). **ALL PASSED в обоих режимах**, ноль runtime-ошибок.
- **Проверено вживую**: `https://localhost` отдаёт новую сборку (бандл `index-DYWvXR3f.js`), граф через HTTPS `nodes:5 edges:3 build_ms:6.54`, 401 без токена, редирект 80→443, импорт CSV (created/updated + построчные ошибки), `npm run build` без ошибок (предупреждение о размере чанка 1.5МБ/491КБ gzip — внутренний портал, не критично).

### Этап 7 завершён (2026‑10‑09, коммит `606c1ee`)
- **Тестовая обвязка** `src/backend/tests/` на **изолированной БД `cmdb_test`** (создаётся автоматически + `alembic upgrade head` в session-фикстуре; URL принудительно переписывается в `conftest.py` ДО импорта `app.*` — **рабочая `cmdb_db` не затрагивается**). Перед каждым тестом: `TRUNCATE ... RESTART IDENTITY CASCADE` всех таблиц, затем сид базового справочника (типы КЕ, атрибуты, пользователи admin/engineer/helpdesk; pbkdf2-хеш считается один раз на сессию). `TestClient` создаётся без контекстного менеджера → lifespan/планировщик не стартует.
- **69 тестов** (21–30 с, покрытие `app` ~85%): `test_health`, `test_auth` (пароли/JWT/просрочка/подделка, local+LDAP-вход с автосозданием, `AuthUnavailable`→503, смена пароля, `allow_dev_header` on/off, RBAC), `test_ci` (CRUD/валидация атрибутов, фильтры q/type/status/os/ip, пагинация, аудит изменений, типы+конструктор атрибутов, связи включая некорректный `rel_type`, граф с исключением рабочих станций), `test_assets` (ПО/лицензии CRUD, утилизация, дефицит+экспирация, назначение/снятие ПО на КЕ), `test_audit` (фильтры, отсутствие эндпоинтов удаления → 405), `test_admin` (пользователи, самоблокировка 422, маскировка секретов+сохранение `***`, sync-runs, уведомления, импорт CSV ci/software с построчными ошибками), `test_integrations` (Zabbix hosts/alarms и AD фейковыми клиентами: маппинг, дубли, архив, дедуп уведомлений, resolve), `test_dashboard` (агрегаты + только High/Disaster), `test_seed` (идемпотентность + демо-цепочка), `test_performance` (**x5 масштаб: 5000 КЕ**, список < 0.5 с, граф < 1.5 с).
- **Найден и исправлен баг**: `POST /api/ci/{id}/relationships` принимал нетипизированный `payload: dict` и вручную строил схему → невалидный `rel_type` давал необработанный `ValidationError` (500) вместо **422**. Теперь сигнатура типизирована `RelationshipCreate` (FastAPI валидирует сам).
- **Инфраструктура тестов**: `Dockerfile` multi-stage (`base` — прод; `test` — ставит `requirements-dev.txt`), `docker-compose.yml` backend получил `target: base`, новый `docker-compose.test.yml` (сервис `tests`, накатывается как override — `docker compose up` его не запускает), `pytest.ini` (`pythonpath=.`), `.gitignore` += `.coverage`/`htmlcov/`/`.pytest_cache/`.
- **Запуск**:
  ```bash
  cd /srv/cmdb
  docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests
  # покрытие:
  docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests pytest --cov=app --cov-report=term-missing
  ```
- Ручные smoke-скрипты (`scripts/smoke_integrations.py`, `scripts/smoke_auth.py`) сохранены как быстрые проверки, но **покрываются** тестами (интеграции добавлены в `tests/test_integrations.py`). ⚠️ `smoke_integrations` на dev-БД создаёт мусорные КЕ (`srv-app-01`/`sw-core-01`) — без необходимости не гонять.

### Этап 8 завершён (2026‑10‑09, коммит `051caf5`)
- **CI/CD**:
  - `.github/workflows/ci.yml` — три job'а: `backend` (pytest на сервисном `postgres:16-alpine`, покрытие), `frontend` (`npm ci && npm run build`), `docker` (сборка образов backend/frontend через buildx, без push).
  - `.github/workflows/release.yml` — по тегу `v*` публикация образов в GHCR (`ghcr.io/<repo lowercase>/{backend,frontend}:<tag>`), job `deploy` — явная точка расширения под конкретный стенд.
  - `.gitlab-ci.yml` — эквивалентный конвейер (stages test/build, postgres-сервис, node build, docker:dind).
  - В CI тесты сами создают `cmdb_test` и накатывают миграции (см. `tests/conftest.py`); рабочая БД не нужна.
- **TLS: внутренний УЦ вместо self-signed** (развитие Этапа 4):
  - `infra/ca/gen_ca.sh` — корневой УЦ (RSA-4096, 10 лет, `basicConstraints=critical,CA:TRUE`); `infra/gen_cert.sh` — серверный сертификат, подписанный УЦ (CN/SAN/срок через `CERT_CN`/`SERVER_NAMES`/`CERT_DAYS`, `FORCE=1` для перевыпуска).
  - nginx отдаёт публичный корневой `ca.crt` по `https://<host>/ca.crt` (установить в доверие клиентам). `infra/certs/` по-прежнему в `.gitignore` (в т.ч. `ca.key`).
  - Проверено: `openssl verify -CAfile ca.crt cmdb.crt` → OK; `openssl s_client` показывает issuer = «CMDB Portal Internal Root CA».
- **Резервное копирование PostgreSQL**: `infra/backup/backup.sh` (pg_dump + gzip, `--clean --if-exists`, ротация `BACKUP_KEEP_DAYS=30`), `restore.sh` (в т.ч. `RESTORE_DB=...` для проверки на отдельной БД), `run_daemon.sh` (busybox crond). Режим `BACKUP_MODE=auto|direct|docker` — в контейнере прямой `pg_dump`, на хосте `docker compose exec db`. Сервис-планировщик — `docker-compose.backup.yml` (ежедневно 02:00 UTC, дампы в `./backups`, исключён из git). Проверено: бэкап + восстановление в `cmdb_restore` (7 КЕ / 3 пользователя / 1 миграция), обе ветки (host `docker exec` и in-container direct).
- **Мониторинг Prometheus + Grafana**: `app/metrics.py` + эндпоинт `/metrics` (прометеевский формат, **без аутентификации**, как `/healthz`; наружу не публикуется). HTTP-метрики `cmdb_http_requests_total{method,path,status}` / `cmdb_http_request_duration_seconds` (path — шаблон маршрута, без кардинальности) + доменные `cmdb_ci_total`, `cmdb_ci_status_total{status}`, `cmdb_critical_alarms`, `cmdb_license_deficit` (собираются на каждый scrape, обёрнуты try/except). Новый пакет `prometheus-client`. `docker-compose.monitoring.yml` — Prometheus (:9090, retention 30 дн.), Grafana (:3001, `GRAFANA_PASSWORD`), postgres_exporter; `infra/monitoring/` — scrape-конфиг, провижининг датасорса и дашборда «CMDB Portal» (9 панелей). Проверено: все 3 target'а Prometheus `up`, Grafana healthy, датасорс и дашборд провижинятся автоматически.
- **Прочее**: `Makefile` (help/up/down/migrate/seed/test/monitoring/backup/restore/logs), `README.md` (обзор + быстрый старт), `infra/README.md` (УЦ, бэкапы, мониторинг, CI), расширенный `.env.example` (POSTGRES_*, BACKUP_*, GRAFANA_PASSWORD, DATABASE_EXPORTER_DSN, CERT_*), `.gitignore` += `.cache/`.
- **Тесты**: +1 тест `/metrics` (публичный доступ, наличие доменных метрик) → **70 passed**, покрытие `app` ~86%.
- **Проверено вживую**: `/metrics` на dev-backend, HTTPS с новым сертификатом + `/ca.crt`, валидность `docker compose config` для всех override-файлов (test/backup/monitoring), JSON дашборда, бэкап+восстановление, планировщик бэкапа, Prometheus/Grafana/export.

### Блок 1 аудита безопасности завершён (2026‑10‑09, коммит `06f5822`)
- План: `SECURITY_REMEDIATION_PLAN.md` (20 находок, 5 блоков). Блок 1 закрывает критичные находки #1 (dev-заголовок), #2 (RBAC sync), #6 (LDAP-инъекция), #7 (перебор паролей), #16 (JWT-секрет).
- `app/security.py`: `is_production()`, `_env_flag()`, `validate_security_config()` (прод: `AUTH_SECRET` ≥ 32 байт, dev-заголовок запрещён), `is_dev_header_allowed()` (prod → всегда False; иначе env `AUTH_ALLOW_DEV_HEADER=true` **и** БД-настройка `allow_dev_header`), `build_ldap_search_filter()` с `escape_filter_chars` (RFC 4515); дефолт `allow_dev_header=False`, предупреждение про временный секрет.
- `app/deps.py`: dev-ветка через новый гейт + отклонение `is_active=False`.
- `app/routers/auth.py` + `app/ratelimit.py`: строгий паттерн `username`; in-process лимитер (`SlidingWindowLimiter`) по логину и IP → `429` + `Retry-After`; пороги `LOGIN_MAX_ATTEMPTS`/`LOGIN_WINDOW_SECONDS`/`LOGIN_LOCKOUT_SECONDS`.
- `app/routers/admin.py`: `POST /integrations/{zabbix,ad}/(sync|alarms)` требуют `Role.ADMIN`; `PUT /integrations/auth` отклоняет `allow_dev_header=true` в проде (422).
- `app/main.py`: `validate_security_config()` в lifespan.
- `infra/nginx/cmdb.conf`: `limit_req_zone` + `limit_req` (10 r/m, burst 5, `limit_req_status 429`) на `= /api/auth/login`.
- `docker-compose.yml`/`.env.example`: `APP_ENV`, `AUTH_ALLOW_DEV_HEADER`, `LOGIN_*`.
- Тесты: `test_auth.py` обновлён, новый `test_security_regression.py`; `conftest.py` сбрасывает лимитер перед каждым тестом. **81 passed** (+11).
- Проверено вживую: `X-Username`→401; viewer/engineer на sync→403; admin→200 (`skipped`); LDAP-injection username→422; HTTPS-логин→200; `nginx -t` ok.

### Блок 2 аудита безопасности завершён (2026‑10‑09, коммит `73625ab`)
- План: `SECURITY_REMEDIATION_PLAN.md`. Блок 2 закрывает критичные находки #3 (журнал аудита физически удаляем), #4 (приложение под владельцем БД), #5 (секреты в открытом виде), #17 (TLS LDAP/AD не валидируется).
- `alembic/versions/b3f1c2a9d7e4_...py` (новый) — `audit_log_immutable()` + триггер `trg_audit_log_immutable` (`BEFORE UPDATE OR DELETE`, `ERRCODE=insufficient_privilege`; `TRUNCATE` намеренно разрешён, чтобы тестовый сброс `_truncate_all` работал); `CREATE EXTENSION pgcrypto`; разовое шифрование существующих `license.license_key`; провижининг least-privilege роли `cmdb_app` при заданном `CMDB_APP_DB_PASSWORD` (создание/пароль/`GRANT` + `REVOKE UPDATE, DELETE, TRUNCATE ON audit_log`).
- `alembic/env.py` — URL миграций берётся из `MIGRATION_DATABASE_URL` (владелец БД, DDL) с фолбэком на `DATABASE_URL`.
- `app/crypto.py` (новый) — `EncryptedText(TypeDecorator)`: `bind_expression`/`column_expression` шифруют и расшифровывают через `pgp_sym_encrypt`/`pgp_sym_decrypt` при `DATA_ENCRYPTION_KEY`; без ключа колонка работает как обычный `Text`. `cache_ok=False`. ⚠️ `pgp_sym_decrypt(bytea,text)` возвращает **text** — без `convert_from`.
- `app/ldap_tls.py` (новый) — `build_tls(verify, ca_certs_file)` c `CERT_REQUIRED` по умолчанию; используется в `app/security.py` (LDAP) и `app/integrations/ad.py` (AD).
- `app/audit.py` — `_is_sensitive()` исключает `password_hash`, `license_key`, `*_password`, `*_token`, `secret` из diff-ов и снимков.
- `app/models.py` — `License.license_key` через `EncryptedText`.
- `app/routers/assets.py` — `_license_out()`/`_is_admin()`: ключ лицензии отдаётся `***` всем, кроме ADMIN (list/create/update).
- `app/security.py` — `validate_security_config()` требует `DATA_ENCRYPTION_KEY` ≥ 32 байт в проде; поля `ldap_tls_verify`/`ldap_ca_cert` в `DEFAULT_AUTH_SETTINGS`.
- `app/routers/admin.py` — поля `tls_verify`/`ca_cert` (AD) и `ldap_tls_verify`/`ldap_ca_cert` (auth).
- `infra/backup/Dockerfile` (новый, `postgres:16-alpine` + `gnupg`) + `backup.sh`/`restore.sh` — gpg AES256 (`BACKUP_ENCRYPTION_PASSWORD`, суффикс `.sql.gz.gpg`), расшифровка при restore; `docker-compose.backup.yml` теперь `build: ./infra/backup`.
- `docker-compose.yml`, `docker-compose.test.yml`, `.env.example`, `README.md`, `infra/README.md` — роль `cmdb_app`/`MIGRATION_DATABASE_URL`/`DATA_ENCRYPTION_KEY`/шифрование бэкапов, off-host выгрузка.
- Тесты: новый `test_security_block2.py` (иммутабельность аудита, отсутствие секретов в аудите, маскировка+шифрование ключа, TLS-дефолты), обновлён `test_auth.py::test_validate_security_config`, `conftest.py` задаёт `DATA_ENCRYPTION_KEY`. **87 passed** (+6).
- ⚠️ Dev-БД теперь под `cmdb_app` (рантайм); миграции — под владельцем `cmdb_user` через `MIGRATION_DATABASE_URL`. Пароль роли приложения: `CMDB_APP_DB_PASSWORD` (dev: `cmdb-app-dev-pass`). Перед миграцией на dev снят бэкап `/tmp/opencode/cmdb_preblock2_20261009T072402Z.sql.gz`.
- Проверено вживую: 2 соединения `cmdb_app` в `pg_stat_activity`; `UPDATE`/`DELETE` по `audit_log` под `cmdb_app` → `permission denied`; admin видит ключ, helpdesk — `***`; сырое `license_key` — base64-шифротекст; бэкап `.sql.gz.gpg` расшифрован и восстановлен в scratch-БД.
- Не сделано: TLS-поля (`tls_verify`/`ca_cert`) пока не выведены в UI `Settings.jsx` (опционально); мусорные dev-артефакты (тестовые ПО/лицензия, `.gpg`-бэкапы) не чистились.

### Блок 3 аудита завершён (2026‑10‑09, коммит `02500e2`)
- План: `SECURITY_REMEDIATION_PLAN.md`. Блок 3 закрывает ТЗ 7.1 (поиск/фильтры <0.5с, граф <1.5с на x5) и находки о 500-ошибках на невалидных данных.
- `app/schemas.py` — `AssignSoftwareIn`; `app/routers/assets.py` — `assign_software` на типизированной схеме: `"software_id":"abc"` → **422** (было 500), неизвестное ПО → 404.
- `app/main.py` — глобальные `@app.exception_handler(IntegrityError)` → **409** и `(DataError)` → **422**. Тесты: дубль AttributeDef → 409, переполнение integer → 422.
- `app/routers/assets.py` — `_utilization_map()` (2 SQL на все лицензии) вместо `_utilization()` в цикле: `list_licenses`/`license_alerts` теперь константное число запросов (регрессия: event listener, ≤8 SQL при N=6).
- `integrations/zabbix.py` — pre-fetch КЕ по `zabbix_host_id` одним запросом; `_acquire_lock()` = `pg_advisory_xact_lock` (7374101 hosts, 7374201 alarms); `_default_ci_type_id()` из настроек.
- `integrations/ad.py` — materialize entries + pre-fetch ПК по имени; `pg_advisory_xact_lock(7374301)`.
- `app/db.py` — `pool_pre_ping=True`, `pool_recycle=1800`, `pool_size=5`, `max_overflow=10`, `pool_timeout=30` (env `DB_POOL_*`).
- `alembic/versions/c9083d7a56e1_block3_perf_indexes.py` (новый) — `pg_trgm` + индексы `ix_audit_log_action`, `ix_audit_log_username`, `ix_alarm_state_severity_started`, `ix_relationship_rel_type`, GIN `ix_ci_name_trgm`/`ix_ci_attrs_gin`.
- `docker-compose.yml`/`.env.example` — `DB_POOL_SIZE`/`DB_MAX_OVERFLOW`/`DB_POOL_RECYCLE`.
- Тесты: `test_performance_block3.py` (новый, 11 шт.) — 422/404/409, константное число SQL, наличие индексов, параметры пула, `default_type_code`. **98 passed** (+11).
- Проверено на стенде: `alembic upgrade head` на dev-БД (b3f1c2a9d7e4 → c9083d7a56e1), backend пересоздан, `/healthz` ok; `EXPLAIN` при `enable_seqscan=off` — Bitmap Index Scan на `ix_ci_name_trgm`/`ix_ci_attrs_gin`, Index Scan `ix_audit_log_action`.
- Не сделано в Блоке 3: `ON CONFLICT`-upsert в синхронизациях (вместо него advisory lock + pre-fetch), N+1 в `get_ci`/`import` не измерялся как деградация, полный x5-нагрузочный замер перенесён в Блок 5.

### Блок 4 аудита завершён (2026‑10‑09, коммит `651fa97`)
- План: `SECURITY_REMEDIATION_PLAN.md`. Блок 4 закрывает прок-эксплуатацию: non-root, healthcheck, nginx-hardening.
- `src/backend/Dockerfile` — `USER app` (`uid=999`); стадия `test` сохраняет root (pytest пишет кэши в /app).
- `src/frontend/Dockerfile` — `npm ci`; база сборки `node:20-bookworm-slim` (**важно**: `node:20-alpine`/musl не ставит `@rollup/rollup-linux-x64-musl` при `npm ci` — известный баг npm#4828, сборка падала). Рантайм — nginx:alpine, статика.
- `infra/nginx/cmdb.conf` + `src/frontend/nginx.conf` — `server_tokens off`, `client_max_body_size 10m`, таймауты 900s для `/api/admin/import` и `/api/admin/integrations/`, HSTS/CSP/XFO/nosniff/Referrer-Policy/Permissions-Policy.
- `infra/nginx/cmdb.conf` — `location = /metrics`: `allow 10/8,172.16/12,192.168/16; deny all`. Prometheus scraпит backend напрямую в compose-сети.
- `docker-compose.yml` — healthcheck'и (nginx: `wget --no-check-certificate https://127.0.0.1/healthz`), `restart: unless-stopped`, `mem_limit`/`cpus`; креды `db` через `${POSTGRES_*}`.
- Тесты: `test_security_block4.py` (+4): docs/metrics открыты по решению, `/api` без токена → 401, импорт >5 МБ → 422, не-root-образ. **102 passed**.
- Проверено: все контейнеры healthy, `backend id` → `uid=999(app)`, заголовки в curl, SPA-ассеты 200.
- ⚠️ Сборка frontend теперь требует network в BuildKit (npm ci). При сбоях «rollup native» — проверить платформу сборки (glibc).
- Не сделано: 4.6 httpOnly-cookie для JWT — отложено (SPA+proxy nginx, без CSRF-инфраструктуры); `npm audit` (4 findings) — в Блок 5.

### Блок 5 аудита завершён (2026‑10‑09, коммиты `30bfd79` + доки)
- План: `SECURITY_REMEDIATION_PLAN.md`. Блок 5 — финальная приёмка: регрессии, CI-аудит зависимостей, smoke, нагрузка, docs.
- **5.1** `test_security_block5.py` (новый, 12 тестов) — RBAC-матрица по всем видам эндпоинтов (чтение всем ролям, запись ADMIN/ENGINEER, удаление/типы/пользователи/настройки/импорт/sync — ADMIN). Покрытие `pytest --cov` → **88%** (цель ≥86%).
- **5.2** CI (`ci.yml`, `.gitlab-ci.yml`): `pip-audit -r requirements*.txt` (0 vulns; `--local` не берём — ловит CVE `pip` самого окружения) и `npm audit --omit=dev` (0 vulns после апгрейда).
- **5.3** UI smoke: оба сценария зелёные — `node scripts/ui_smoke.mjs` (admin) и `UI_VIEWER=1 node scripts/ui_smoke.mjs` (helpdesk). Исправлен дефолт login в скрипте: viewer-режим логинился `admin`'ом (ошибка скрипта, не приложения).
- Прод-CVE: `react-router-dom` **6.28 → 7.18.4** (GHSA-wrjc-x8rr-h8h6, GHSA-337j-9hxr-rhxg). Vite-сборка, admin+viewer smoke, API-контракты не пострадали.
- **5.4** Нагрузочный чек x5 — `test_performance.py` (5000 КЕ, список <0.5 с, граф <1.5 с) зелёный в полном прогоне.
- **5.5** `infra/README.md` — секция hardening + CI-раздел; этот HANDOFF и план — финальные.
- Итог: **114 passed**, покрытие 88%, `pip-audit`/`npm audit --omit=dev` — 0 уязвимостей, все сервисы healthy.

### Повторный аудит: находка C-1 закрыта (2026‑10‑13)
- Проблема: `validate_security_config()` проверял только длину (≥ 32 байт), поэтому **публично известные заглушки из репозитория** (`dev-secret-change-me-…` из `docker-compose.yml`, `ci-secret-…` из CI) проходили прод-валидацию → подделка JWT любой роли (включая admin) тем, кто видел репозиторий.
- `app/security.py`: `_KNOWN_INSECURE_SECRETS` (dev/CI/test-заглушки) + `_INSECURE_SECRET_MARKERS` (`change-me`, `change_me`, `changeme`, `placeholder`, `example`, регистр не важен) + общий `_reject_weak_secret(name)` для `AUTH_SECRET` и `DATA_ENCRYPTION_KEY` (сообщение об ошибке не печатает само значение). `is_production()` теперь принимает и `APP_ENV=prod` — опечатка больше не отключает прод-проверки (был fail-open).
- `docker-compose.yml`, `.env.example`: комментарии обновлены — дефолты только для dev и в продакшене отвергаются; перечислены обязательные переменные.
- Тесты: `test_auth.py::test_validate_security_config_rejects_known_dev_secrets`, `::test_validate_security_config_treats_prod_alias_as_production`. Полный прогон — **141 passed** (+2).
- Проверено вживую в контейнере: `APP_ENV=production` + dev-заглушка → `RuntimeError` при старте (lifespan в `main.py`); `APP_ENV=prod` + заглушка → тот же отказ; уникальные секреты (32+ байта) → старт ok.

### Повторный аудит: находка C-2 закрыта (2026‑10‑13)
- Проблема: лимитер входа ключевался по `request.client.host` — за nginx это IP nginx-контейнера, **общий для всех**. 10 неудачных попыток от кого угодно блокировали вход всему порталу (глобальный лок-аут); словари `_failures`/`_locked_until` росли без ограничений (перебор случайных логинов = рост памяти процесса).
- `app/clientip.py` (новый) — `resolve_client(request) -> (ip, source)`: `X-Forwarded-For`/`X-Real-IP` учитываются только если прямой peer в `TRUSTED_PROXIES` (IP/CIDR через запятую; по умолчанию пусто = не доверяем никому). Из XFF берётся первый **недоверенный** адрес при обходе справа налево (nginx дописывает реального клиента в конец, подделанное начало цепочки не используется). Нормализует `::ffff:<v4>`, `ip:port`, `[v6]:port`, игнорирует мусор, режет цепочку до 16 прыжков. Если реального клиента нет (все прыжки доверенные) → `ip=None`: IP-ключ не применяется (лучше без ключа, чем общая блокировка).
- `app/ratelimit.py` — `max_keys` (`LOGIN_LIMITER_MAX_KEYS`, 10 000) + амортизированная уборка (`sweep_every` операций: просроченные ключи/блокировки удаляются) + `_enforce_capacity()` после записи: инвариант `len <= max_keys` соблюдается в любой момент; вытесняются самые «несвежие» ключи и блокировки с ближайшим сроком. Добавлен `sizes()` для метрик.
- `app/routers/auth.py` — ключи из `resolve_client()`; при неопределённом клиенте пишется предупреждение и лимитер учитывает только логин.
- `app/metrics.py` — гейдж `cmdb_login_limiter_keys{kind="failures"|"locked"}` (видно атаку на состояние).
- `docker-compose.yml` — `TRUSTED_PROXIES=172.16.0.0/12` (приватные сети Docker, где живёт nginx) + `LOGIN_LIMITER_MAX_KEYS`; порт backend **`127.0.0.1:8010:8000`** (loopback): иначе XFF можно подделать, достучавшись до backend напрямую, и `8010` обходил TLS-шлюз (перекликается с C1 в `POST_AUDIT_IMPROVEMENT_PLAN.md`, Этап A). `.env.example`, `README.md` (матрица портов), `infra/nginx/cmdb.conf` (комментарий о связке) — обновлены.
- Тесты: `tests/test_clientip.py` (11 юнитов), `tests/test_ratelimit.py` (7 юнитов: окно, истечение, границы памяти, вытеснение), `test_auth.py` +4 интеграционных (лок-аут per-client, подделка XFF слева/с недоверенного peer, ограничение памяти). Полный прогон — **162 passed** (+21).
- Проверено вживую (docker): backend `127.0.0.1:8010` — loopback отвечает `200`, внешний интерфейс `10.100.80.50:8010` — отказ; `https://localhost/healthz` — `200`; клиент A (XFF `203.0.113.10`): 10×401 → 429; клиент B (`203.0.113.20`) через тот же прокси: `200` (до фикса был бы 429); `cmdb_login_limiter_keys` публикуется.
- Не сделано: разделяемое состояние лимитера между репликами (плана M2 — Redis/БД).

### Повторный аудит: находка C-3 закрыта (2026‑10‑13)
- Проблема: `metrics_middleware` при несовпавшем маршруте (404) брал метку пути из `request.url.path` — произвольного и полностью управляемого клиентом. Перебор путей (`/ghost1`, `/ghost2`, …) создавал неограниченное число серий: рост памяти backend и TSDB Prometheus (метка `cmdb_http_requests_total{path=...}`). Тот же класс проблемы — метка `method`: uvicorn принимает произвольный токен (`PROPFIND`, `FOO`, …), а метод уходил в метку как есть.
- `app/metrics.py` — метки только из белого списка: `path_label()` берёт шаблон маршрута (`/api/ci/{ci_id}`), а для несовпавших путей — `/api/*` (по известному префиксу) либо единый бакет `<unmatched>`; `method_label()` пропускает стандартные HTTP-методы, остальное → `OTHER`. Собственный `/metrics` из счётчиков по-прежнему исключён. Экспортированы `UNMATCHED_LABEL`/`OTHER_METHOD`, тесты не зависят от внутренностей.
- Тесты: новый `tests/test_metrics_cardinality.py` (17 тестов: юниты метки пути/метода + интеграционные — 40 уникальных 404-путей не дают сырых меток, число серий не растёт линейно, шаблон маршрута используется вместо id, `PROPFIND` → `OTHER`, `/metrics` не считает себя). Разбор экспозиции — официальным `prometheus_client.parser`, не регуляркой (значение метки содержит `{}`).
- Проверено вживую: 1 серия → после 50 запросов к уникальным путям (прямо и через `https://localhost`) **3 серии** (`/api/*`, `<unmatched>`, `/healthz`); строки с `ghost` в экспозиции отсутствуют; `curl -X PROPFIND /healthz` → `405`, в метках `method="OTHER"`.
- Влияние на дашборд: панель `sum(rate(cmdb_http_requests_total[5m])) by (path)` теперь показывает агрегированные бакеты вместо сырых путей (серий у панели становится меньше, смысл сохраняется).

### Повторный аудит: находка C-3b закрыта (2026‑10‑13)
- Проблема (найдена при проверке C-3, тот же класс «вход клиента → ресурс»): ни в одном compose-файле не было секции `logging:` → драйвер `json-file` без `max-size`/`max-file`. Содержимое логов частично управляется клиентом: nginx пишет в access-log URI запроса (в контейнере `access.log` — симлинк на `/dev/stdout`, т.е. идёт в драйвер), uvicorn — путь и трейсбеки. Перебор путей/мусорные URI = управляемая запись на диск. На этом хосте `/var` уже доходил до 100% (`containerd` 6.9 ГБ + build cache), из-за чего PostgreSQL уходил в цикл `PANIC: could not write to file "pg_logical/replorigin_checkpoint.tmp": No space left on device`. Логи контейнеров при этом никто не ограничивал: `nginx` 5 МБ, `db` 23 МБ и без потолка.
- `docker-compose.yml` — якорь `x-logging: &default-logging` (`json-file`, `max-size: ${LOG_MAX_SIZE:-10m}`, `max-file: ${LOG_MAX_FILES:-3}`) и `logging: *default-logging` у `backend`, `nginx`, `frontend`, `db`. Аналогично — `tests` (`docker-compose.test.yml`), `prometheus`/`grafana`/`postgres-exporter` (`docker-compose.monitoring.yml`), `backup` (`docker-compose.backup.yml`). Итог: до 30 МБ на контейнер, лимит настраивается без правки compose.
- `.env.example` — новые `LOG_MAX_SIZE=10m`, `LOG_MAX_FILES=3` с пояснением, зачем (заполнение диска через URI); заодно в `README.md` добавлены в таблицу «Конфигурация» `TRUSTED_PROXIES`, `LOGIN_LIMITER_MAX_KEYS`, `LOG_MAX_*` + подраздел «Логи контейнеров»; в `infra/README.md` — раздел «Логи контейнеров» и пункт в «Hardening».
- **Исправлена дыра в собственной правке C-2**: в `.env.example` `TRUSTED_PROXIES` был пуст, а README предлагает `cp .env.example .env` как штатный dev-путь — то есть документированный сценарий возвращал исходный дефект C-2 (клиент у всех один = адрес nginx, серия неудачных входов блокирует вход всему порталу). Теперь в `.env.example` стоит `172.16.0.0/12` (как в compose), явно помечено «ПРОД: сузить до IP прокси». Плюс `security._warn_if_client_ip_unresolvable()` — в продакшене при пустом `TRUSTED_PROXIES` пишем WARNING с последствием (отказ старта не годится: прямой доступ без прокси — валидная схема); вне прода — no-op, поэтому dev не шумит. Тест: `test_validate_security_config_warns_when_trusted_proxies_empty` (warning есть при пустом, нет при заданном, нет вне прода). Проверено вживую в контейнере — текст предупреждения печатается.
- Проверка конфигурации: `docker compose config -q` для всех четырёх вариантов (базовый, test, monitoring, backup) — OK; `docker compose config` показывает `logging={'driver': 'json-file', 'options': {'max-file': '3', 'max-size': '10m'}}` у всех сервисов, интерполяция внутри якоря работает.
- Проверено вживую: все 7 работающих контейнеров пересозданы, `docker inspect … {{.HostConfig.LogConfig}}` → `json-file map[max-file:3 max-size:10m]` у каждого; после записи ~19 МБ в stdout PID 1 nginx-контейнера в каталоге логов появились `-json.log` + `-json.log.1` + `-json.log.2` (по 10 МБ) вместо одного растущего файла; тестовый мусор удалён пересозданием nginx, итоговый каталог логов 4 КБ. Сервисы после пересоздания: backend/db/nginx/frontend healthy, Grafana и Prometheus `200`, `https://localhost/healthz` и `127.0.0.1:8010/healthz` — `200`. Полный прогон: **179 passed**.
- Остаточный риск: одна запись больше лимита пишется целиком (json-file не режет запись), но реальный URI ограничен `large_client_header_buffers` nginx (несколько КБ), а общий объём всё равно ограничен ротацией. Не сделано: алерт на свободное место в `/var` (Prometheus/node_exporter отсутствует — БД уже падала при 100%); ротация логов на хосте (`/var/log`) вне Docker-скоупа.

### Повторный аудит: находка C-4 закрыта (2026‑10‑13)
- Проблема: `app/seed.py` брал пароль из `SEED_USER_PASSWORD` с дефолтом `cmdb-dev-pass` независимо от `APP_ENV`. `make seed` в продакшене создавал `admin`/`engineer`/`helpdesk` с **публично известным** паролем из репозитория (роль `admin` — полный доступ, включая управление пользователями) — открытый админ-доступ для любого, кто читал исходники.
- `app/seed.py` — новая `resolve_seed_password()` вызывается **до** первой записи в БД (fail fast, без частично засеянного состояния): dev — `SEED_USER_PASSWORD` или `cmdb-dev-pass`; prod — только явный пароль ≥ 12 символов и не заглушка (иначе `RuntimeError`, ничего не коммитится), а без переменной учётки создаются **без** локального пароля (`password_hash = NULL`) → вход только через AD/LDAP, с предупреждением в лог. Уже существующие хеши по-прежнему не перезаписываются (идемпотентность).
- `app/security.py` — `DEV_SEED_PASSWORD`/`KNOWN_DEV_PASSWORDS` (единый источник dev-пароля), `is_weak_password()` (длина + заглушки: `_looks_like_placeholder` + список dev-паролей), `_looks_like_placeholder()` вынесена из `_reject_weak_secret()` вместо дублирования, `assert_no_known_dev_passwords()` — прод-проверка при старте: если у пользователя с локальным паролем хеш совпадает с dev-паролем, приложение **не стартует** и печатает готовый SQL (`UPDATE "user" SET password_hash = NULL WHERE username = 'admin';`). Проверок не больше 10 (каждая ~0.25 c pbkdf2). Вне прода — no-op, поэтому dev/тесты не замедляются.
- `app/main.py` — вызов `assert_no_known_dev_passwords()` в lifespan сразу после `validate_security_config()`.
- Тесты: `tests/test_seed_password.py` (15 тестов) — prod отклоняет `cmdb-dev-pass`/`short`/`Change-Me-2026!!`/`placeholder-*` и не пишет в БД; prod без пароля создаёт учётки без локального входа (и вход по dev-паролю через API → 401); prod с сильным паролем пускает только его; dev работает из коробки и предупреждает о слабом env-пароле; старт блокируется при dev-пароле в БД, разрешён после смены, no-op в dev, потолок проверок логируется.
- Того же класса дыра на **записи**, а не только в сиде: `POST/PATCH /api/admin/users` принимали любой пароль ≥ 8 символов, включая `cmdb-dev-pass` (то есть админ мог завести учётку, после которой прод не стартует). Оба эндпоинта теперь отклоняют публично известный dev-пароль (`422` + понятное сообщение, `is_known_dev_password()`); политику длины (`min_length=8`) не менял, чтобы не ломать контракт API. Проверено вживую: создание с dev-паролем → `422` (пользователь не создан), смена пароля существующего пользователя на dev-пароль → `422`, смена на обычный пароль → `200` и вход работает. Побочный эффект демонстрации: вернуть `helpdesk` прежний dev-пароль через API больше нельзя (это и есть защита) — штатное состояние dev-БД восстановлено прямым UPDATE.
- Побочно найден и исправлен дефект обвязки тестов: `alembic/env.py` вызывал `fileConfig(...)` с дефолтным `disable_existing_loggers=True`, что **гасило логгеры, созданные до миграций** — в pytest (миграции идут в процессе) отключался `cmdb.seed`, и `caplog` молча не видел предупреждений приложения (на этом мои же тесты сначала «падали» при корректном коде). Теперь `disable_existing_loggers=False`; прод не затронут (в контейнере миграции — отдельный процесс).
- Проверено вживую: против рабочей БД, засеянной dev-паролем, прод-старт (`APP_ENV=production` + валидные секреты) → `RuntimeError` с текстом про `'admin'` и SQL для исправления; в dev та же проверка — no-op; `alembic upgrade head` → exit 0; `python -m app.seed` в dev → `[seed] готово`, пароли не тронуты; backend после рестарта healthy (`/healthz` 200, `https://localhost/healthz` 200). Полный прогон: **193 passed**.
- Остаточное: если БД засеяна в dev и переведена в прод, приложение не стартует до смены пароля — это осознанный fail-closed (сообщение содержит готовую команду). Пароль `engineer`/`helpdesk` проверяется так же, как `admin`. Автовосстановление не делал: сид не переписывает существующие хеши. Порядок выхода из состояния (нужен ручной шаг, т.к. портал не стартует и API недоступен):
  1. `docker compose exec -T db psql -U cmdb_user -d cmdb_db -c 'UPDATE "user" SET password_hash = NULL WHERE username = $$admin$$;'` (для каждой учётки из ошибки);
  2. задать `SEED_USER_PASSWORD` (≥ 12 символов, не заглушка) и выполнить `make seed` — пароль установится только у учёток без локального хеша;
  3. проверить вход и убрать `SEED_USER_PASSWORD` из окружения, если прод-вход должен идти через AD/LDAP.
- Остаточное (честно): проверка — чёрный список, а не политика паролей. Ловится только `cmdb-dev-pass`; скопированный из форка/документации `admin123` пройдёт. В админ-API политика по-прежнему `min_length=8` без сложности — сознательно не менял контракт; структурное решение (длина/энтропия + блок-лист частых паролей) — отдельная задача.
- Остаточное: при >10 пользователей с локальным паролем проверка при старте усекается (warning в лог) — неограниченный pbkdf2 по всем учёткам замедлил бы старт (~0.25 c на пользователя). В проде локальные хеши есть только у сид-учёток, поэтому на практике потолок не достигается.
- Остаточное: в проде проверка выполняется до старта планировщика и требует доступной БД — если БД недоступна, backend не поднимется (crash-loop вместо «healthy-но db: down»). Считаю это приемлемым: без БД портал всё равно не работает, а healthcheck и `restart: unless-stopped` восстановят его после подъёма БД. В dev/тестах проверки БД нет вообще (ранний `return` до открытия сессии).

### Не сделано (остаток продукта)
- Все 8 этапов плана завершены; backend, UI, автотесты (Этап 7) и эксплуатационная обвязка (Этап 8) готовы.
- **Домен «Учёт картриджей» (B1–B5) закрыт 2026‑10‑27** (коммиты `28ebb30`…`adab826`, push `02185fb..20b4109`). Осталось операторское: заполнить каталог `cart_model` + совместимость в dev/prod через `/cart-models` (ресурсы — из каталога Kyocera) и включить сбор счётчика страниц (B4, Settings→Интеграции) — тогда расход картриджей и рекомендации закупок на дашборде наполнятся реальными данными.
- **Исправления по аудиту** (`SECURITY_REMEDIATION_PLAN.md`): все 5 блоков выполнены. Вне scope (рекомендации, задокументированы): 4.6 httpOnly-cookie для JWT; CVE `pip` в CI-окружении (не наши зависимости); push ветки на удалёнку.
- Опциональные улучшения (не требуются ТЗ): **E2E-тест фронтенда** в браузере (сейчас только jsdom-smoke `ui_smoke.mjs`); код-сплиттинг бандла (1.5 МБ / 491 КБ gzip); подключение реальных Zabbix/AD (сейчас интеграции проверены фейками и ручными запусками).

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
5. ~~**Frontend-остаток (Этап 6)**~~ — DONE (commit `b076024`): топология (React Flow+dagre), админ-раздел (пользователи, типы/атрибуты, настройки, синхронизация+CSV-импорт, аудит), CRUD КЕ/ПО/лицензий, «Лицензии и ПО», ролевое меню. См. раздел «Этап 6».
6. ~~**License module**~~ — DONE (backend Stage 2 + UI Stage 6).
7. ~~**Testing (Этап 7)**~~ — DONE (commit `606c1ee`): pytest + TestClient, 69 тестов на изолированной БД, покрытие ~85%, найден и исправлен баг с `rel_type` (500→422). См. раздел «Этап 7».
8. ~~**CI/CD + deploy (Этап 8)**~~ — DONE (commit `051caf5`): GitHub Actions + GitLab CI, внутренний УЦ (TLS), ежедневные бэкапы PostgreSQL (30 дн.), мониторинг Prometheus/Grafana, `/metrics`. См. раздел «Этап 8».
9. ~~**Security Block 1 (аудит)**~~ — DONE (commit `06f5822`): dev-заголовок выключен по умолчанию + прод-гейт, RBAC на sync-триггерах, LDAP-escape, rate-limit входа, валидация конфигурации. См. раздел «Блок 1 аудита».
10. ~~**Security Block 2 (аудит)**~~ — DONE (commit `73625ab`, план `07f704c`): append-only `audit_log`, least-privilege роль `cmdb_app`, исключение/маскирование/шифрование секретов (pgcrypto), TLS-валидация LDAP/AD, шифрованные бэкапы. См. раздел «Блок 2 аудита».
11. ~~**Security Block 3 (аудит)**~~ — DONE (commit `02500e2`): N+1 устранён, `assign_software` типизирован, 409/422-обработчики, пул соединений, индексы (миграция `c9083d7a56e1`), sync pre-fetch + advisory lock, `default_type_code`. См. раздел «Блок 3 аудита».
12. ~~**Security Block 4 (аудит)**~~ — DONE (commit `651fa97`): non-root backend, `npm ci` на glibc, healthcheck/restart/лимиты, nginx headers+limits+timeouts, `/metrics` для приватных сетей, креды через env. См. раздел «Блок 4 аудита».
13. ~~**Security Block 5 (аудит)**~~ — DONE (commit `30bfd79` + доки план/HANDOFF/infra-README): RBAC-матрица (12 тестов, покрытие 88%), `pip-audit` + `npm audit --omit=dev` в CI, x5-нагрузочный чек (5000 КЕ) зелёный, UI smoke admin/viewer «ALL PASSED», react-router-dom 6→7 (2 CVE закрыты). План: `SECURITY_REMEDIATION_PLAN.md`.
14. **Опционально (вне аудита)**: httpOnly-cookie для JWT (вместо localStorage); push ветки `main` на удалёнку; при апгрейдах зависимостей следить за `npm audit`/`pip-audit` в CI.
15. ~~**Повторный аудит, C-1**~~ — DONE (2026‑10‑13): прод отклоняет секреты-заглушки (dev/CI) помимо проверки длины; `APP_ENV=prod` тоже считается продакшеном. См. раздел «Повторный аудит: находка C-1».
16. ~~**Повторный аудит, C-2**~~ — DONE (2026‑10‑13): лимитер входа ключуется по реальному клиенту (`TRUSTED_PROXIES` + `app/clientip.py`), состояние ограничено `LOGIN_LIMITER_MAX_KEYS`, backend-порт привязан к loopback. См. раздел «Повторный аудит: находка C-2».
17. ~~**Повторный аудит, C-3**~~ — DONE (2026‑10‑13): метки HTTP-метрик из белого списка (шаблон маршрута / `<unmatched>` / `/api/*`, метод → `OTHER`), перебор путей и методов не создаёт серий. См. раздел «Повторный аудит: находка C-3».
18. ~~**Повторный аудит, C-3b**~~ — DONE (2026‑10‑13): ротация логов контейнеров `json-file` (`LOG_MAX_SIZE=10m`/`LOG_MAX_FILES=3`, якорь `x-logging` во всех compose-файлах) — клиентский URI в access-log nginx больше не может бесконечно забивать `/var`, где лежит и `cmdb_pgdata`. См. раздел «Повторный аудит: находка C-3b».
19. ~~**Повторный аудит, C-4**~~ — DONE (2026‑10‑13): `make seed` в проде больше не создаёт учётки с публично известным `cmdb-dev-pass` (пароль только из явного `SEED_USER_PASSWORD`, иначе локальный вход не включается), а при старте в проде приложение отказывается работать, если такой пароль уже лежит в БД. См. раздел «Повторный аудит: находка C-4».
20. **Открыто после повторного аудита** (не реализовано): средние — N+1 в `get_ci`/CSV-импорте, отсутствие `require_role(ADMIN)` на admin-GET, plaintext-секреты в `integration_setting`; порт-периметр из `POST_AUDIT_IMPROVEMENT_PLAN.md` (frontend `3000`, Prometheus `9090`, Grafana `3001`, дефолт `GRAFANA_PASSWORD`); алерт на свободное место в `/var` (нет node_exporter; `/var/lib/containerd` занимает ~7 ГБ при разделе 8.1 ГБ).
    **Инцидент 2026‑10‑14 (подтверждение пункта на практике):** `/var` снова дошёл до 100% — PostgreSQL (`db`) ушёл в crash‑loop (`FATAL: could not write lock file "postmaster.pid": No space left on device`), `/healthz` отдавал `DB unavailable` (рестартующий контейнер выпадал из DNS). Восстановлено `docker builder prune --all -f` — освобождено **3.46 ГБ** build‑кэша (`/var` → 63%, все сервисы healthy, данные целы: КЕ 39, активы 1, лицензии 2, аудит 355). **Не применялись** `docker container prune` / `image prune -a`: на хосте контейнеры другого проекта `notes_ai_service-*` (порт 8000) — их нельзя трогать. Последствие: build‑кэш пуст, первый после инцидента `make test` / `docker compose build` пересобирает слои без кэша (медленнее, нужен network). Инцидент подтверждает необходимость node_exporter + алерта на свободное место.
21. ~~**Закоммитить и запушить закрытые находки C‑1/C‑2/C‑3b/C‑4**~~ — DONE (2026‑10‑14): коммит `95876ef` (23 файла; полный прогон с R0 — 212 passed). Правки домена `cmdb.ptgs.ru` (`docker-compose.yml` `CORS_ORIGINS`, `infra/nginx/cmdb.conf` `server_name`, `.gitignore` `cert/`) вынесены **отдельным коммитом** `8d8fdd8`; сам каталог `cert/` с сертификатами в git не попадает (gitignore). См. раздел «Session Handoff — 2026‑10‑14» в начале документа.
22. **UI, Раунд 2 (2026‑10‑14): анализ и план готовы** — `UI_IMPROVEMENT_PLAN.md` §9–§16. Два **Critical с потерей данных/неработающим сценарием**, подтверждённые чтением кода: D1 — инженер при редактировании лицензии затирает `license_key` маскирующей заглушкой `***` (`Licenses.jsx:44-70` + `assets.py:273-286`); D2 — фильтр по датам в журнале перемещений всегда отдаёт 422, т.к. фронт шлёт `DD.MM.YYYY`, а бэкенд ждёт ISO (`MovementJournal.jsx:159-169` vs `movements.py:31-32`), плюс без `customParseFormat` диапазон после «назад» превращается в 10 января. Первопричина регресса: новые экраны (Employees/MovementJournal/MovementAct/IdentityQr) обошли слой контрактов P0–P2 — `DataTable` используют 3 из 14 реестров, `useQueryState` — 1 из 9, при этом `Employees.jsx:58-75` ≡ `MovementJournal.jsx:36-53` (побайтовая копия). Отсюда порядок: R0 → R1 (в т.ч. ESLint-стражи + негативные smoke-сценарии), затем R2 (масштаб 5000 КЕ: неограниченный граф, пикеры с `page_size=200/500`, экспорт через `apiAll`), R3 (gzip/кэш, redirect-back после логина), R4 (a11y/тема/формы = старый P3). Раунд 2 накладывать **поверх** коммита безопасности из п. 21. **Статус: Раунд 2 ЗАКРЫТ (2026‑10‑14): R0 `9a18181`, R1 `20c0bff`+`c7738d3`(+workflow `2243338`), R2 `831a3cd`+`f3d0ba6`, R3 `5acf305`+`bd16f77`, R4 — свежие коммиты** (детали каждого — в session-секциях выше). Итоговые прогоны: pytest 226, lint 0, vitest 14, ui_smoke admin+viewer ALL PASSED. Остатки: ручной Lighthouse-аудит (Login/CIList/Employees) и 360px-проверка в реальном браузере — нет Chrome в окружении. Push выполнен 2026‑10‑14 (`d64a149..97f5885`, workflow-коммит прошёл без ограничений scope).

23. ~~**UI P1+P2-пакеты (2026‑10‑27) + домен картриджей B1–B5**~~ — DONE (2026‑10‑27): UI-пакеты `4a68c1e..b1cd99d` (+push), удаление атрибута из КЕ `413df43`, inv-маппинг `c82eb89`, глобальный фильтр «Локация» `eb83e8d`/`02185fb`; домен «Учёт картриджей» целиком: B1 справочники/канон/совместимость `28ebb30`, B2 реестр+автомат+установка `d1971b2`, B3 заявки+приёмка `e0de1f7`, B4 счётчик страниц из Zabbix + дашборд `31eea60`, B5 витрина статусов/инв.номера/CSV/глобальный-поиск `adab826`. **Push выполнен 2026‑10‑27 (`02185fb..20b4109`, ahead=0).** Итоговые гейты: pytest 287 exit=0, vitest 14, lint 0, build, admin+viewer ui_smoke ALL PASSED (шаги 15–19/15v–17v). Детали и уроки — в session-секциях выше. Остаток: заполнить каталог картриджей в dev (см. «Не сделано»), E2E в реальном браузере по-прежнему нет.

## How to run & verify (для следующего агента)
```bash
cd /srv/cmdb
./infra/ca/gen_ca.sh                  # внутренний корневой УЦ (один раз, в infra/certs/)
./infra/gen_cert.sh                   # серверный сертификат, подписанный УЦ (infra/certs/)
docker compose up -d --build          # backend: http://localhost:8010, портал: https://localhost, фронт dev: http://localhost:3000
docker compose run --rm backend alembic upgrade head   # миграции (MIGRATION_DATABASE_URL → владелец cmdb_user)
# восстановление зашифрованного бэкапа:
BACKUP_ENCRYPTION_PASSWORD=... ./infra/backup/restore.sh backups/<файл>.sql.gz.gpg
docker compose run --rm backend python -m app.seed     # типы/атрибуты/пользователи+пароли (идемпотентно)
docker compose run --rm backend python -m scripts.smoke_integrations  # smoke интеграций
docker compose run --rm backend python -m scripts.smoke_auth          # smoke аутентификации
# автотесты (Этап 7) — изолированная БД cmdb_test, рабочая cmdb_db не затрагивается:
docker compose -f docker-compose.yml -f docker-compose.test.yml run --rm tests
curl http://localhost:8010/healthz    # {"status":"ok","db":"ok"}
curl http://localhost:8010/metrics    # метрики Prometheus (cmdb_ci_total, ...)
curl -k https://localhost/healthz     # HTTPS через nginx
curl -k https://localhost/ca.crt      # корневой сертификат УЦ (установить в доверие)
# эксплуатация (Этап 8):
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d   # Prometheus :9090, Grafana :3001
docker compose -f docker-compose.yml -f docker-compose.backup.yml up -d backup # ежедневные бэкапы -> ./backups
./infra/backup/backup.sh              # ручной бэкап
./infra/backup/restore.sh backups/<файл>.sql.gz   # восстановление (аварийное)
# UI smoke (портал должен быть собран и запущен: docker compose up -d --build frontend)
cd src/frontend && npm i --no-save jsdom && node scripts/ui_smoke.mjs && cd -
UI_VIEWER=1 UI_USER=helpdesk node scripts/ui_smoke.mjs   # режим read-only (хелпдеск)
```
Портал (Этапы 5–6): `https://localhost` (сертификат внутреннего УЦ — принять предупреждение либо установить `ca.crt`) или dev `http://localhost:3000` —
логин `admin` / `cmdb-dev-pass` (инженер `engineer`, читатель `helpdesk`). Страницы: Дашборд, Реестр КЕ,
Топология, Лицензии и ПО; для admin — «Администрирование» (пользователи, типы/атрибуты, настройки,
синхронизация+CSV-импорт, аудит). SPA ходит в API по относительным путям `/api/...` (прокси nginx),
CORS не участвует.

Аутентификация (Этап 4):
```bash
# логин (dev-пароли: cmdb-dev-pass для admin/engineer/helpdesk, см. seed)
TOK=$(curl -s -X POST -H 'Content-Type: application/json' \
  http://localhost:8010/api/auth/login \
  -d '{"username":"admin","password":"cmdb-dev-pass"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')
curl -H "Authorization: Bearer $TOK" http://localhost:8010/api/auth/me
```
RBAC в dev: основной путь — Bearer-токен. Заголовок `X-Username` **выключен по умолчанию**;
включается только вне прода при одновременном `AUTH_ALLOW_DEV_HEADER=true` (env) **и**
`allow_dev_header=true` (настройка через `PUT /api/admin/integrations/auth`). В `APP_ENV=production`
заголовок запрещён всегда, а старт требует `AUTH_SECRET` ≥ 32 байт **и** не равный известным
заглушкам из репозитория (`validate_security_config`, находка C-1 повторного аудита).
Лимитер входа ключуется по логину и по **реальному** IP клиента: X-Forwarded-For/X-Real-IP
учитываются только от доверенных прокси (`TRUSTED_PROXIES`, в compose `172.16.0.0/12`),
иначе берётся адрес сокета (подробности — `app/clientip.py`, находка C-2).
Без токена/заголовка API возвращает 401. Вход дополнительно защищён лимитером (429 + `Retry-After`).

CSV-импорт (Этап 6, только admin; UI: Администрирование → Синхронизация):
```bash
curl -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' \
  --data-binary "$(python3 -c "import json;print(json.dumps({'kind':'ci','content':open('data.csv').read()}))")" \
  http://localhost:8010/api/admin/import
# CSV-заголовки КЕ: name,type_code,status,description,managed_by + атрибуты (ip,os,...)
# CSV-заголовки ПО: name,vendor,sw_type,version; upsert по name, ошибки построчно
```
Полезно: `docker compose logs backend | tail -50` — там traceback'и ошибок.

## Key decisions already made
- Stack: FastAPI + SQLAlchemy 2.1 + PostgreSQL 16 + **psycopg3** (`psycopg[binary]`); Alembic for migrations.
- Backend URL in dev: **http://localhost:8010** (host port 8000 occupied by unrelated service `/srv/notes_ai_service` — do not kill it).
- Dev-контейнер backend монтирует `./src/backend:/app` — изменения кода подхватываются без пересборки образа (нужен restart).
- Frontend: React 18 + Ant Design 5 + Vite; прод-сборка статична и раздаётся nginx-контейнером (порт 3000) с прокси `/api` → backend; локальный дев-сервер `npm run dev` (VITE_PROXY_TARGET, дефолт http://localhost:8010).
- Docker Compose for local/staging (2 vCPU / 4 GB RAM target).
- Language of UI/docs: Russian (per TЗ).
- Scope: internal IT-department-only portal; graph only for critical chain Бизнес-сервис → ПО → Сервер → Сетевое устройство (no graph for PCs).
- **DB-роли (Блок 2 аудита):** рантайм ходит под least-privilege `cmdb_app` (`DATABASE_URL`), миграции/DCL — под владельцем `cmdb_user` (`MIGRATION_DATABASE_URL`). Роль `cmdb_app` создаётся миграцией `b3f1c2a9d7e4` при заданном `CMDB_APP_DB_PASSWORD`; у неё нет `UPDATE`/`DELETE`/`TRUNCATE` на `audit_log` (плюс триггер `trg_audit_log_immutable`). Тесты НЕ провижинят роль (в `docker-compose.test.yml` пароль не задан).
- **Шифрование секретов:** колонки с `EncryptedText` (`license.license_key`) шифруются pgcrypto при заданном `DATA_ENCRYPTION_KEY` (≥ 32 байта; в prod обязателен). Бэкапы шифруются gpg AES256 при `BACKUP_ENCRYPTION_PASSWORD` (суффикс `.sql.gz.gpg`).

## File Locations (for future agents)
- `/srv/cmdb/HANDOFF.md` – this handoff document.
- `/srv/cmdb/SECURITY_REMEDIATION_PLAN.md` – план исправлений по аудиту (20 находок, 5 блоков, DoD, журнал выполнения).
- `/srv/cmdb/TZ_CMDB_Portal.txt` – extracted requirements (read this, not the docx).
- `/srv/cmdb/src/backend/` – backend (FastAPI in `app/`, `db.py`, `tests/`, Dockerfile (targets `base`/`test`), requirements).
- `/srv/cmdb/src/frontend/` – SPA (React+AntD): `src/pages/` (Login, Dashboard, CIList, CICard, Topology, Licenses, admin/{Users,CITypes,Settings,Sync,Audit}), `src/components/` (AppLayout, CIFormModal), `Dockerfile` (multi-stage→nginx), `nginx.conf` (SPA+прокси), `scripts/ui_smoke.mjs` (env `UI_VIEWER=1` — режим хелпдеска).
- `/srv/cmdb/docker-compose.yml` – backend + nginx (TLS 80/443) + frontend (3000) + postgres; `/srv/cmdb/docker-compose.test.yml` – сервис `tests`; `docker-compose.backup.yml` – планировщик бэкапов; `docker-compose.monitoring.yml` – Prometheus/Grafana/postgres_exporter.
- `/srv/cmdb/infra/` – `gen_cert.sh` + `ca/gen_ca.sh` (внутренний УЦ), `nginx/cmdb.conf` (TLS-терминатор), `backup/` (backup.sh/restore.sh/run_daemon.sh), `monitoring/` (prometheus.yml + провижининг Grafana), `README.md` (эксплуатация).
- `/srv/cmdb/.github/workflows/` – `ci.yml` (тесты/сборка) и `release.yml` (публикация в GHCR); `/srv/cmdb/.gitlab-ci.yml` – альтернатива; `/srv/cmdb/Makefile` – типовые операции.

## Contact & Escalation
- Lead Architect: [Name]
- DevOps Lead: [Name]
- Project Manager: [Name]

---
*This document is generated automatically by the OpenCode Handoff skill.*
