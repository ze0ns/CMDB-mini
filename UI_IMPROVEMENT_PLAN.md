# План улучшения UI (CMDB Portal)

Дата: 2026‑10‑12. Статус: **этапы P0, P1, P2 выполнены** (P0 — `7260f8a`, P1 и P2 — см. HANDOFF), **P3 не начинался**. База: `main` @ `f5a5d44`.
**Раунд 2 (2026‑10‑14)** — повторный анализ после появления новых экранов: см. §9–§16, он **имеет приоритет** над старым P3 (его пункты перенесены в §13). Этап **R0 выполнен** (2026‑10‑14).
Метод: чтение кода фронтенда (`src/frontend/src`), инвентаризация UX-паттернов
(`grep`), сверка с ограничениями ТЗ (поиск/фильтр ≤ 0.5 с, граф ≤ 1.5 с, 3 роли,
русский UI, AD, ~5000 КЕ).

Документ дополняет `POST_AUDIT_IMPROVEMENT_PLAN.md` (безопасность/инфра) и не
дублирует его: здесь только **интерфейс и взаимодействие**.

---

## 1. Область и метод

Оценивался клиент SPA: React 18 + Vite 5 + Ant Design 5 (`ru_RU`) + dayjs(`ru`),
`@xyflow/react` + `@dagrejs/dagre` для топологии. Проверены все 14 экранов,
2 общих компонента (`AppLayout`, `CIFormModal`), новый `GroupedTable`, стили
`index.css` (108 строк), `status.js` (метки/цвета), `api.js`/`auth.jsx`.

Инвентаризация показала: **`sorter` — 0**, **`Skeleton` — 0**, **`Breadcrumb` — 0**,
**`ErrorBoundary` — 0**, **`aria-`/`role`/`alt` — 0**, `scroll={{x}}` — только в 2 экранах,
URL-состояние — только в `CIList`.

---

## 2. Карта UI (как есть)

```mermaid
flowchart TB
  subgraph Shell["Оболочка (AppLayout)"]
    SID["Sider (Menu, breakpoint=lg)"]
    HDR["Header: пользователь + роль + Выход"]
    CNT["Content (margin 24)"]
  end
  subgraph Public["Без авторизации"]
    LOGIN["Login"]
  end
  subgraph Main["Основные экраны"]
    DASH["Dashboard (KPI + таблицы)"]
    CILIST["CIList (реестр КЕ, URL-state)"]
    CICARD["CICard (Descriptions + связи + ПО + аварии + история)"]
    ASSETS["ItAssets (реестр + Drawer)"]
    TOPO["Topology (ReactFlow + dagre)"]
    LIC["Licenses (Tabs)"]
  end
  subgraph Admin["Админ (role=admin)"]
    USERS["Users"]
    TYPES["CITypes"]
    SETTINGS["Settings (Zabbix/AD/Auth)"]
    SYNC["Sync (ручные прогоны + CSV import)"]
    AUDIT["Audit"]
  end
  LOGIN --> Shell
  Shell --> Main
  Shell --> Admin
```

Состояния данных сегодня: `Spin` по центру (`App.jsx:18`, `Dashboard.jsx:47`,
`CICard.jsx:329`, `Topology.jsx:137`), `Table loading` в списках, `Empty` в 5 файлах,
ошибки — `Alert` (7 мест), inline-`div` (1), `message.error` (несколько).

---

## 3. Находки

Формат: **ID — что не так — доказательство — влияние.**

### 🔴 P0. Дефекты и рассогласования (видны пользователю прямо сейчас)

- **U1. ИТ‑Активы, Drawer: сырые коды вместо меток.**
  `ItAssets.jsx:286` — колонка «Тип» печатает `type_code` (`server`), `ItAssets.jsx:290` —
  статус КЕ печатает сырой enum и цвет захардкожен (`s === 'in_service' ? 'green' : 'default'`).
  Ожидается имя типа и `STATUS_META[s].label/color`. **Влияние:** русский UI нарушен,
  читаемость страдает.
- **U2. Выход в шапке продублирован и противоречив.** `AppLayout.jsx:93-101`:
  триггер dropdown подписан «Выход», внутри пункт «Выйти», рядом роль‑тег.
  **Влияние:** неоднозначный аффорданс (кнопка-«ссылка» для раскрытия меню).
- **U3. Нет Error Boundary.** `App.jsx` — ошибка рендера даёт белый экран без
  восстановления. **Влияние:** потеря контекста, нет кнопки «Повторить».
- **U4. Ошибки показываются 3 разными способами.** `Alert` (`Settings.jsx:54`,
  `Audit.jsx:144`), inline-`div` (`CIList.jsx:174`), `message.error`
  (`ItAssets.jsx`/`Settings`). В списках нет кнопки «Повторить».
  **Влияние:** несогласованный UX, сложно тестировать.
- **U5. `document.title` статичен** (`index.html:7`), нет навигационных «хлебных
  крошек». На CICard — только `ArrowLeftOutlined` без указания, куда возврат.
  **Влияние:** ориентация в приложении, история вкладок неинформативна.

### 🟠 P1. Производительность и отзывчивость (влияет на восприятие требований ТЗ)

- **U6. Один монолитный бандл ~1.59 МБ (505 КБ gzip).**
  `vite.config.js` без `build.rollupOptions`, нет `React.lazy`. `@xyflow/react` + `dagre`
  попадают в основной чанк и грузятся даже тем, кто не открывает топологию.
  **Влияние:** медленный первый рендер; прямо противоречит духу «отзывчивого» портала.
- **U7. Нет skeleton‑загрузки** (`Skeleton` — 0 совпадений). Дашборд/карточка
  показывают центрированный `Spin`, затем «прыжок» контента. **Влияние:** CLS, ощущение
  медленной работы.
- **U8. Фильтры/пагинация в URL только у `CIList`.** `ItAssets`, `Audit`, `Users`,
  `Licenses` сбрасывают состояние при возврате из карточки/Drawer. **Влияние:** потеря
  контекста при типовом сценарии «список → карточка → назад».
- **U9. Нет сортировки колонок** (`sorter` — 0) ни в одном реестре. При ~5000 КЕ
  отсортировать список в UI нельзя. **Влияние:** ключевой сценарий CMDB недоступен.
- **U10. Нет адаптивных таблиц** в `CIList`/`ItAssets` (`scroll={{x}}` только в
  `Audit.jsx:152`, `Licenses.jsx:455`), нет выбора/закрепления колонок.
  **Влияние:** на ноутбуках/планшетах контент обрезается.
- **U11. Поиск по submit** без debounce и подсветки (`CIList.jsx:122-159`,
  `Audit.jsx`, `Users.jsx`). **Влияние:** лишние клики; нет мгновенной обратной связи.

### 🟡 P2. Согласованность, доступность, дизайн‑система

- **U12. Доступность на нуле:** ни одного `aria-`/`role`/`alt`; клик по строке таблицы
  без клавиатурного эквивалента (`onRow.onClick`); кастомный узел графа —
  `<div class="ci-node">` с `onClick` (`Topology.jsx:36-48`). **Влияние:** непригодно для
  keyboard‑only, риск в гос/корпоративном контуре.
- **U13. Кастомные кликабельные зоны без focus‑стилей** (`GroupedTable` заголовок,
  `.ci-node`) и без `prefers-reduced-motion` для анимаций графа.
- **U14. Рассогласованная локализация/форматы:** `SEVERITY_META` — англ. («Disaster»,
  «High»), даты то `DD.MM.YYYY`, то `DD.MM.YYYY HH:mm` вперемешку.
- **U15. Два источника цветов:** AntD `color`‑токены (Tag) + hex из `status.js`
  (Progress/legend/dot). `index.css` — hardcoded hex без переменных.
  **Влияние:** рассинхрон палитры при изменениях.
- **U16. `ConfigProvider` только с локалью** (`main.jsx:14`) — нет `theme`/токенов,
  нет тёмной темы, нет брендирования.

### 🟢 P3. Рекомендации (фичи, повышающие ценность портала)

- **U17. Глобальный поиск (Cmd+K)** по КЕ/активам/ПО — единая точка входа в CMDB.
- **U18. Управление колонками** (видимость, плотность, закрепление шапки).
- **U19. Экспорт списков в CSV** из UI (импорт уже есть).
- **U20. Топология:** фильтр по типу/статусу, поиск узла, легенда типов связей,
  экспорт PNG/SVG, режим полного экрана.
- **U21. Дашборд:** кликабельные KPI (метрика → отфильтрованный список),
  авто‑обновление и метка «обновлено в HH:MM».
- **U22. CICard:** хлебные крошки, быстрые действия (копировать ID/имя),
  прямая ссылка на узел в Zabbix UI (витрина `zabbix` уже есть).
- **U23. Формы:** клиентская валидация атрибутов по типу, подсказки формата
  (date/select/json), защита от закрытия заполненной формы.
- **U24. Адаптивность и мобильность:** `Login` фикс‑ширина 380 (`Login.jsx:29`),
  `Content margin: 24`, топология `calc(100vh - 140px)` — на мобиле тесно/обрезается.

---

## 4. Дизайн‑система и технические контракты (основа для P0–P3)

Вводим тонкий слой поверх AntD (без замены библиотеки, KISS):

| Артефакт | Назначение | Контракт (сигнатура) |
|---|---|---|
| `theme/tokens.js` | единая палитра/токены (статусы, типы, spacing) | `export const colors = { status: {...}, type: {...} }` |
| `components/PageHeader.jsx` | заголовок + breadcrumbs + действия | `({ title, breadcrumbs?, extra? })` |
| `components/ErrorState.jsx` | единая ошибка с «Повторить» | `({ title?, error, onRetry? })` |
| `components/AsyncBoundary.jsx` | Suspense + ErrorBoundary | `<AsyncBoundary fallback>` |
| `components/DataTable.jsx` | реестр: сортировка, scroll.x, showTotal | `({ columns, rows, total, page, onPageChange, ... })` |
| `hooks/useQueryState.js` | фильтры/пагинация в URL | `(defaults) => [state, setState]` |
| `hooks/useDocumentTitle.js` | заголовок вкладки | `(title: string)` |
| `lib/format.js` | единые форматы даты | `fmtDate(v)`, `fmtDateTime(v)` |

Целевые потоки данных не меняются (REST + JWT), меняется только представление и
состояние на клиенте:

```mermaid
flowchart LR
  URL["URL (query)"] --> QS["useQueryState"]
  QS --> FETCH["api()/apiAll()"]
  FETCH --> TBL["DataTable (server paging/sort)"]
  TBL --> CARD["CICard / Drawer"]
  CARD --> URL
  ERR["Ошибка"] --> ES["ErrorState (+ Повторить)"]
```

---

## 5. План по этапам

Принцип: сначала дефекты и единообразие, затем скорость, затем фичи, затем полировка.
Каждый этап завершается `npx vite build` + `node scripts/ui_smoke.mjs` (+ `UI_VIEWER=1`) +
обновлением `HANDOFF.md`. Новые интеракции покрываем в `ui_smoke.mjs`.

### Этап P0 — «Дефекты и единообразие» (≈0.5–1 день) — ✅ ВЫПОЛНЕНО

| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| P0‑1 | Метки/цвета КЕ в Drawer ИТ‑актива | `pages/ItAssets.jsx:286-291` | «Тип» = имя типа, «Статус» = `STATUS_META` label+color |
| P0‑2 | `PageHeader` c breadcrumbs на всех экранах | new `components/PageHeader.jsx`, все pages | CICard/Drawer/админ — видимая навигация |
| P0‑3 | `ErrorBoundary` + `AsyncBoundary` | new `components/AsyncBoundary.jsx`, `App.jsx` | искусственная ошибка → «Что‑то пошло не так» + Повторить |
| P0‑4 | Единый `ErrorState` в списках | `CIList.jsx:174`, `ItAssets`, `Audit`, `Users`, `Licenses`, `Settings` | ошибка = `Alert`/`ErrorState` с «Повторить», без inline‑div |
| P0‑5 | Шапка: `Avatar` + dropdown (Профиль/Выход), убрать дублирование | `components/AppLayout.jsx:93-102` | один триггер, пункт «Выйти» |
| P0‑6 | `useDocumentTitle` на каждом маршруте | new hook + pages | заголовок вкладки = имя страницы/КЕ |
| P0‑7 | URL‑состояние фильтров в `ItAssets`/`Audit`/`Users`/`Licenses` | new `hooks/useQueryState.js` + pages | «назад» из карточки сохраняет фильтр/страницу |

Оценка: **S×7**. Риск низкий, регрессии покрываются `ui_smoke`.

### Этап P1 — «Скорость и отзывчивость» (≈1–2 дня)

> **Статус: выполнен.** P1‑1/P1‑2 — `f5a5d44`; P1‑3…P1‑6 — см. HANDOFF
> (DataTable со скелетоном/scroll/showTotal, серверная сортировка
> `sort`/`order` в `list_cis`/`list_assets`, debounce 250 мс + подсветка
> в CIList/ItAssets/Audit). Прогоны admin + `UI_VIEWER=1` — ALL PASSED.

| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| P1‑1 | Route‑level code‑splitting (`React.lazy` + `Suspense`) | `App.jsx` | каждая страница — отдельный чанк |
| P1‑2 | `manualChunks`: `antd`, `xyflow+dagre`, `react` | `vite.config.js` | Topology‑чанк не грузится на дашборде |
| P1‑3 | Skeleton для Dashboard/CICard/списков | pages + `DataTable` | нет «прыжка» контента (CLS→0) |
| P1‑4 | Серверная сортировка колонок (`sorter`) | backend `ci.py`/`it_assets.py` + `DataTable` | сортировка по name/status/дате |
| P1‑5 | `scroll={{x}}`, `showTotal`, плотность — единообразно | `DataTable`, реестры | нет обрезки на 1280px |
| P1‑6 | Debounce‑поиск (250 мс) + подсветка совпадений | `CIList`, `ItAssets`, `Audit` | поиск без нажатия «Найти»; ≤0.5 с сохраняется |

Оценка: **M×6**. Требует небольших правок бэкенда (порядок сортировки в `list_cis`/
`list_assets`) — согласовать с `POST_AUDIT` (там `M4/M5` про импорт, не конфликтует).

### Этап P2 — «Информационная архитектура и фичи» (≈2–4 дня)

> **Статус: выполнен.** Реализовано единым набором правок фронтенда и бэкенда —
> см. HANDOFF (глава P2). Прогоны `ui_smoke` admin + `UI_VIEWER=1` — ALL PASSED
> и на vites‑preview (:3011), и на docker‑frontend (:3000); `pytest` — 139 passed.

| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| P2‑1 | Глобальный поиск (Cmd+K, «/») по КЕ/активам/ПО | `components/GlobalSearch.jsx`, `AppLayout.jsx` | оверлей, 3 параллельных запроса (все поддерживают `q`), Enter открывает карточку; мгновенное закрытие (`transitionName=''`) |
| P2‑2 | Дашборд: кликабельные KPI + авто‑обновление 60 с + «Обновлено в» | `pages/Dashboard.jsx` | KPI ведёт в отфильтрованный список (`/it-assets?...`) |
| P2‑3 | CICard: копирование ID/имени, ссылка «В Zabbix» | `pages/CICard.jsx`, `utils/clipboard.js`, backend `get_ci` → `zabbix_web_url` | ссылка строится из `integration_setting.zabbix.url` + `zabbix_host_id` |
| P2‑4 | Экспорт CSV из реестров КЕ и ИТ‑Активов | `utils/csv.js`, `CIList.jsx`, `ItAssets.jsx` | файл с текущими фильтрами; `;` + BOM (русский Excel) |
| P2‑5 | Топология: фильтр типа/статуса, поиск узла, легенда рёбер, полный экран | `pages/Topology.jsx`, backend `get_graph?status=`, `status.js` (EDGE_TYPE_META) | фильтры живут в URL и шерятся; подсветка/затемнение узлов; fullscreen |

Оценка: **M–L×5**.

### Этап P3 — «Полировка, доступность, тема» (≈2–3 дня)

| ID | Задача | Приёмка |
|---|---|---|
| P3‑1 | a11y: `aria`/`role`, keyboard для строк и узлов, focus‑стили, reduced‑motion | навигация без мыши, контраст AA |
| P3‑2 | Токены темы + тёмная тема (AntD `theme.algorithm`) | переключатель темы, единая палитра статусов |
| P3‑3 | Формы: валидация по типу атрибута, подсказки, guard заполненной формы | нельзя сохранить невалидное; предупреждение при закрытии |
| P3‑4 | Единые форматы даты и русские метки severity | нет смешения форматов/языков |
| P3‑5 | Адаптивность: Login, Content, топология на мобиле | 360px без горизонтального скролла |

Оценка: **M×5**.

---

## 6. Метрики приёмки

- **Бандл:** основной чанк (gzip) ↓ не менее чем на 30% после P1‑1/P1‑2; топология —
  отдельный ленивый чанк.
- **Отзывчивость:** сохранены требования ТЗ (поиск/фильтр ≤ 0.5 с, граф ≤ 1.5 с) —
  фиксируем замером в `ui_smoke`/живой проверкой, без регрессий.
- **Консистентность:** `sorter`/`showTotal`/`ErrorState` присутствуют во всех реестрах;
  0 inline‑`div`‑ошибок; 0 сырых enum‑кодов в UI.
- **Доступность:** нет кликабельных элементов без клавиатурного эквивалента;
  Lighthouse a11y ≥ 90 на Login и CIList.
- **Регрессии:** `ui_smoke` (admin + viewer) — ALL PASSED; новые интеракции покрыты.

---

## 7. Что НЕ делаем (YAGNI)

- Не меняем стек и не уходим с AntD; не вводим состояние‑менеджер (Redux/Zustand) —
  хватает URL + хуков.
- Не делаем SSR/Next; SPA под nginx‑прокси сохраняем.
- Не переписываем топологию (ReactFlow+dagre даёт ≤1.5 с); только фильтры/поиск/легенда.
- Не внедряем i18n‑фреймворк — приложение одноязычное (ru); достаточно вынести строки
  в `status.js`/токены.

---

## 8. Резюме для агентов Plan и Build

- **Ветка/процесс:** локальные коммиты в `main` по этапам (P0 → P1 → P2 → P3),
  без push; каждый этап — отдельный коммит + запись в `HANDOFF.md`.
- **Порядок:** P0 обязателен первым (дефекты видны пользователю и дёшевы).
  P1 — единственный этап с правками бэкенда (сортировка в `list_cis`/`list_assets`).
- **Контракты для Build:** новые общие компоненты и хуки из §4 — сигнатуры фиксированы;
  страницы переводим на них инкрементально, не ломая существующие маршруты и RBAC.
- **Проверка на каждом шаге:** `npx vite build`; `node scripts/ui_smoke.mjs` и
  `UI_VIEWER=1 node scripts/ui_smoke.mjs`; расширять smoke под новые интеракции.
- **Не трогать:** `POST_AUDIT_IMPROVEMENT_PLAN.md`/`SECURITY_REMEDIATION_PLAN.md`
  (другая область), dev‑данные (реальный актив `it_asset id=3`), миграции.
- **Критерий «done» этапа:** сборка зелёная, smoke ALL PASSED, все новые интеракции
  покрыты, `HANDOFF.md` обновлён.

---
---

# РАУНД 2 (2026‑10‑14): анализ и план после новых экранов

## 9. Область, метод и главная причина регресса

**Что изменилось с 2026‑10‑12:** после этапов P0–P2 в портал добавлены 4 экрана и
2 компонента, **не пропущенные через слой контрактов §4**: `pages/Employees.jsx`,
`pages/MovementJournal.jsx`, `pages/MovementAct.jsx`, `components/IdentityQr.jsx`
(коммиты `660848b`, `dd16e31`, `cae469a`, `3d90f10`, `1003e14`). Метод: полное
чтение всех 39 файлов `src/frontend/src`, сверка каждого вызова с бэкендом
(`src/backend/app/routers/*.py`), `npx vite build` с замером чанков,
проверка nginx‑конфигов на сжатие/кеширование.

### 9.1 Матрица усыновления общих контрактов (главная находка раунда)

Слой `PageHeader`/`ErrorState`/`DataTable`/`useQueryState`, введённый в P0–P1,
**новыми экранами игнорируется там, где он дороже всего:**

| Экран | `DataTable` | `useQueryState` | `useDocumentTitle` | Error+**retry** | Skeleton | cancel‑guard | `highlight()` |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|
| CIList (эталон P0/P1) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| ItAssets (эталон) | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |
| Employees (новый) | ❌ raw `<Table>` | ❌ свой хенд‑ролл | ✅ | ✅ | ❌ | ✅ | ❌ |
| MovementJournal (новый) | ❌ raw `<Table>` | ❌ **копия Employees** | ✅ | ✅ | ❌ | ✅ | ❌ |
| MovementAct (новый) | — | — | ❌ | ⚠️ см. D3 | — | ❌ | — |
| admin/Users | ❌ raw `<Table>` | ❌ | ✅ | ✅ | ❌ | ❌ | — |
| admin/CITypes | ❌ raw `<Table>` ×2 | ❌ | ✅ | ✅ | ❌ | ❌ | — |
| admin/Sync | ❌ raw `<Table>` | ❌ | ✅ | ❌ (только `message.error`) | Card `loading` | ❌ | — |
| admin/Settings | ❌ raw `<Table>` | ❌ | ✅ | ❌ (`Alert` без retry) | Card `loading` | ❌ | — |
| Licenses | ❌ raw `<Table>` ×2 | ✅ | ✅ | ✅ | ❌ | ❌ | — |

**Вывод‑первопричина:** `DataTable` используют **3 из 14** реестров, `useQueryState` —
**1 из 9** проверенных. При этом `Employees.jsx:58-75` и `MovementJournal.jsx:36-53` —
**побайтовая копия** одного и того же хенд‑ролл‑синка URL. Контракты существуют, но
**ничем не охраняются**: ни ESLint‑правилом, ни тестом. Любая новая страница может
законно их обойти, и это воспроизводится из раунда в раунд. Поэтому Раунд 2 начинается
не с «ещё одного компонента», а с **механизма принуждения** (§11, R1).

```mermaid
flowchart LR
  subgraph Now["Как сейчас (регресс)"]
    P1["Новая страница"] -->|"копи-пейст"| ADHOC["свой useEffect +\nсвой sync URL"]
    ADHOC --> DRIFT["расхождение поведения\nи 403/422 в проде"]
  end
  subgraph Target["Целевая схема"]
    P2["Новая страница"] --> UAL["useAsyncList (abort+cancel)"]
    P2 --> UQS["useQueryState (URL)"]
    P2 --> DT["DataTable"]
    UAL & UQS & DT --> GUARD["ESLint no-restricted-*\n+ ui_smoke-страж"]
  end
```

---

## 10. Находки раунда 2

Формат: **ID — доказательство (file:line) — что не так — влияние.** Все Severity
подтверждены чтением кода (не догадками).

### 🔴 D. Дефекты, которые теряют данные или ломают сценарий (не «косметика»)

- **D1. Инженер уничтожает лицензионный ключ при любом редактировании лицензии.**
  `Licenses.jsx:44-48` предзаполняет форму из `{...lic}`, где бэкенд отдал
  `license_key: "***"` (маскирование для не‑admin: `assets.py:181-182`), поле есть в
  форме (`Licenses.jsx:107`), `onFinish` (`Licenses.jsx:57-65`) отправляет его как
  есть, а `update_license` (`assets.py:273-286`) делает `setattr(lic, 'license_key',
  '***')` без разбора. **Итог: реальное значение ключа безвозвратно перезаписано
  заглушкой.** Это тихая потеря данных с привилегированной ролью. Требуется и
  фронт (не слать маскированное поле), и сентинель на бэкенде (паттерн уже есть в
  `admin.py:175`). **Sev: Critical.**
- **D2. Фильтр по датам в журнале перемещений не работает вообще.**
  `MovementJournal.jsx:159-169` кладёт в URL/запрос `strings` из `RangePicker` с
  `format="DD.MM.YYYY"`, т.е. `date_from=01.10.2026`; бэкенд объявляет
  `date_from: date` (`movements.py:31-32`) и парсит **только ISO** → **422 на любую**
  выборку диапазона, а `api.js:47-52` выводит pydantic‑сообщение `d.msg` дословно —
  английский валидационный текст в `ErrorState` русского UI. Второй дефект того же
  места: `:82` восстанавливает пикер через `dayjs('01.10.2026')`, а плагин
  `customParseFormat` не подключён (в `main.jsx:6,10` только `dayjs/locale/ru`) →
  после «назад»/перезагрузки диапазон превращается в **10 января**. **Sev: Critical**
  (функция недоступна + искажённое состояние).
- **D3. Настройки интеграций можно перезаписать пустотой после сбоя загрузки.**
  `Settings.jsx:34-39` (и ещё три карточки по тому же шаблону, всего ~120 строк
  копипасты `:28-93, 249-339, 344-443, 448-497`): при ошибке GET показывается `Alert`
  **без retry** и форма остаётся пустой; последующий PUT уходит с пустыми полями, и
  сентинель `***` (`admin.py:175,298,454`) спасает только уже замаскированные значения,
  но не отсутствовавшие в форме. **Sev: High** (конфигурация прод‑интеграций).
- **D4. Инженеру показывается кнопка «Удалить», которая всегда даёт 403.**
  Колонка действий `ItAssets.jsx:603-624` рендерится по `canWrite`
  (= admin+engineer, `auth.jsx:51`), тогда как `DELETE /api/it-assets/{id}` требует
  `Role.ADMIN` (`it_assets.py:234`). То же расхождение — в `Licenses` удалении
  (`canWrite` vs `assets.py:296` ADMIN). **Sev: High** (обещание действия, которого нет).
- **D5. Фильтр колонки в списке лицензий фильтрует только текущую страницу.**
  `Licenses.jsx:304-305`: `filters: software.slice(0, 50)` + `onFilter` поверх
  **серверной** пагинации (`:482-489`); серверный фильтр `software_id`
  (`assets.py:200-209`) не используется. Пользователь видит «отфильтрованный» список,
  который на деле является подмножеством 20 строк одной страницы, а опции молча
  обрезаны до 50. **Sev: High.**
- **D6. `PageHeader` без `title`.** `Licenses.jsx:418-420` — единственный экран без
  видимого заголовка; `useDocumentTitle` (`:238`) есть, поэтому smoke его не ловит.
  **Sev: Medium.**
- **D7. `ErrorState` получает объект ошибки вместо строки.** `MovementAct.jsx:50-57`
  кладёт в `setError` сам `ApiError`, `ErrorState.jsx:9` интерполирует объект →
  баннер вида `Error: Недостаточно прав` — английский префикс в русском UI. Остальные
  страницы корректно используют `e.message`. **Sev: Medium.**
- **D8. Deprecated‑проп `destroyOnClose`.** `Employees.jsx:344`, `Users.jsx:182`,
  `CITypes.jsx:271,343`, `Licenses.jsx:90,184` — в antd 5.25+ это `destroyOnHidden`
  (установлено 5.29.3) → warning в консоли при каждом открытии. **Sev: Low.**

### 🟠 S. Гонки и состояние (системно)

- **S1. `api()` не умеет отмену.** `api.js:15-56` — нет `signal`. Единственная защита
  от «поздний ответ перезаписал ранний» — ручной `cancelled`-флаг, который есть лишь
  в 4 местах (`CIList.jsx:72-109`, `MovementJournal.jsx:77-78`, `Employees.jsx:82-101`,
  `Licenses` — ❌). **Sev: Medium** (первопричина S2).
- **S2. Неснятые guard'ы = неверные данные на экране.** `CICard.jsx:420-431` (быстрый
  переход `/ci/1`→`/ci/2` может показать КЕ №1), `ItAssets.jsx:500-538` (быстрая смена
  статуса/страницы → смешанные строки, `setLoading(false)` гасит спиннер по первому
  ответу), `Dashboard.jsx:42-59` (interval 60 с без `visibilitychange` и без защиты от
  наложения — медленный ответ перетирает свежий), `GlobalSearch.jsx:102-123` (два
  запроса подряд: старый тройковый ответ перекрывает новый), `Topology.jsx:178-191`,
  `Licenses.jsx:240-262` (`catch(() => setSoftware([]))` и `catch(() => {})` — тихий
  провал: пустой список ПО и пропавшие алерты без ErrorState), `Users.jsx:33-41`,
  `CITypes.jsx:41-47`, `Sync.jsx:76-118`, `Settings.jsx` (setState после await в
  несмонтированной форме → «useForm is not connected»). **Sev: High.**
- **S3. Два модальных архитектурных стиля.** `CITypes.jsx:251-259, 323-331` вызывает
  `form.validateFields()` в `onOk` без `catch` → unhandled rejection при валидации;
  остальные страницы используют `form.submit()` + `onFinish`. Плюс мёртвый
  `e.stopPropagation()` в `CITypes.jsx:139-143` (у таблицы нет `onRow`).
  **Sev: Medium.**
- **S4. «Утечка» состояния формы.** `CITypes.jsx:376-384`: `Form.Item __options`
  размонтируется при смене типа поля, но `preserve` по умолчанию → `saveAttr:75-84`
  продолжает сериализовать устаревшие `options` в payload неселекта.
  **Sev: Medium.**
- **S5. Дублирование URL-механики.** См. §9.1: `Employees.jsx:58-75` ≡
  `MovementJournal.jsx:36-53` ≡ частично `DataTable.jsx:44-48`; `PAGE_SIZE_OPTIONS`
  объявлен дважды (`Employees.jsx:32`, `MovementJournal.jsx:12`).
  **Sev: High** (это и есть канал регресса).

### 🟡 L. Масштаб: не выдерживает 5000 КЕ (требование ТЗ)

Матрица поддержки бэкендом параметров списков (проверено в `routers/*.py`):

| Эндпоинт | page/total | `q` | фильтры | `sort/order` | ограничение размера |
|---|:--:|:--:|:--:|:--:|---|
| `/api/ci` | ✅ | ✅ | ✅ | ✅ 6 полей | page_size ≤ 500 (`deps.py:85`) |
| `/api/it-assets` | ✅ | ✅ | ✅ | ✅ 7 полей | ≤ 500 |
| `/api/employees` | ✅ | ✅ | ✅ | ✅ 3 поля | ≤ 500 |
| `/api/movements` | ✅ | ✅ | ✅ | ❌ (фикс. created desc) | ≤ 500 |
| `/api/audit` | ✅ | ❌ | ✅ | ❌ | ≤ 500 |
| `/api/assets/software` | ✅ | ✅ | `sw_type` | ❌ (фикс. name) | ≤ 500 |
| `/api/assets/licenses` | ✅ | ❌ | `software_id`, `expiring_days` | ❌ | ≤ 500 |
| `/api/assets/licenses/alerts` | ❌ | ❌ | `warning_days` | ❌ | **грузит все лицензии** (`assets.py:400`) |
| `/api/dashboard` | ❌ | ❌ | ❌ | ❌ | тяжёлые агрегаты на каждый запрос |
| `/api/ci/graph` | ❌ | ❌ | `types`, `status` | ❌ | **нет cap'а вообще** (`ci.py:230-291`) |
| `/api/ci/{id}` | — | — | — | — | history ≤ 100, movements ≤ 200, **alarms без лимита** (`ci.py:412-414`) |

- **L1. Топология: неограниченный граф + dagre в основном потоке.**
  `ci.py:230-291` возвращает все КЕ четырёх типов без `limit`/`root`/глубины,
  `Topology.jsx:212-233` считает раскладку dagre синхронно в `useMemo` для всех узлов,
  xyflow рендерит их в DOM. Бейдж `build_ms` (`Topology.jsx:245, 298-300`) меряет
  **только SQL**, поэтому заявленные ТЗ «граф ≤ 1.5 с» на 5000 КЕ — иллюзия: клиентская
  часть доминирует и не измеряется. **Sev: Critical** для цели по масштабу.
- **L2. Пикеры привязки молча обрезаны до первой страницы.**
  `ItAssets.jsx:201-206` тянет `/api/ci?page_size=200` и `software?page_size=200` для
  attach‑селекта с **клиентской** фильтрацией по label (`:302-307`, `:372-379`) →
  при 5000 КЕ инженер не может присоединить актив, которого нет в первых 200, не уходя
  в другую страницу. `Settings.jsx:112` — `it-assets?page_size=200` для правил
  сопоставления; `CICard.jsx:179` — `software?page_size=500`; `Licenses.jsx:241` —
  `page_size=500` + клиентская пагинация (`:528`). **Sev: Critical** (блокирующий
  рабочий сценарий на штатном объёме).
- **L3. Режим группировки = шквальный последовательный опрос.**
  `apiAll` (`api.js:60-72`) идёт **последовательным** `for` по 200 записей, cap 2000,
  каждая страница повторяет `COUNT(*)` (`ci.py:353`); вызывается из
  `CIList.jsx:81-82` и `ItAssets.jsx:509-514`. Дальше `GroupedTable.jsx:86-95` рендерит
  все до 2000 строк в таблицах **без пагинации**, а `GroupedTable.jsx:18-26` +
  инлайн‑`groupKey` из `CIList.jsx:292` перебирают бакеты на **каждый** рендер родителя.
  Пользователь получает многопотопную заморозку и молчаливое «показаны первые 2000».
  **Sev: High.**
- **L4. Поиск по каждому нажатию клавиши в модалках КЕ.** `CICard.jsx:78-93, 148` и
  `MoveModal:282-304, 372` зовут `/api/ci?q=`/`/api/employees` из `Select.onSearch`
  без debounce и отмены → ILIKE + `COUNT(*)` по 5000 строкам на символ, ответы могут
  прийти вразнобой. **Sev: High.**
- **L5. Экспорт CSV несовпадет с тем, что видно.** `CIList.jsx:114-145` и
  `ItAssets.jsx:457-498` собирают файл через `apiAll` (cap 2000, **игнорирует
  текущий `sort/order`**, предупреждение только тостом), а `utils/csv.js:21-27` отдаёт
  **data: URL** вместо Blob (лимиты длины у Safari/Chrome; в `IdentityQr.jsx:13-21`
  уже есть правильный Blob+revoke). В `csv.js:6-11` нет защиты от formula injection
  (`=`, `+`, `-`, `@` в начале значения). **Sev: Medium.**
- **L6. Даты и часовые пояса расходятся при транспорте.** `Licenses.jsx:59-62` шлёт
  `toISOString()` от локальной полуночи, плагинов `utc`/`timezone` нет (`main.jsx`),
  колонка в БД — `DateTime(timezone=True)` (`models.py:264-267`), а бэкенд сравнивает с
  UTC‑now (`assets.py:210-214, 422`) → лицензия, истекающая «сегодня» в MSK+3, попадает
  в просроченные на день раньше; фронт-разница в днях (`Licenses.jsx:347-352`) с этим
  расходится. **Sev: Medium** (влияет на предупреждения об окончании лицензий).

### 🔵 C. Оболочка, сессия и доставка

- **C1. Возврат на нужный экран после логина — мёртвый код.** `RequireAuth`
  (`App.jsx:58, 66`) редиректит `to="/login"` **без** `state.from`, тогда как
  `Login.jsx:22` читает `location.state?.from?.pathname`. Диплинк `/ci/123` при
  истёкшей сессии → после входа пользователь на дашборде. Тот же путь у `api.js:30-34`:
  401 → `window.location.assign('/login')` (полная перезагрузка SPA, без redirect‑а).
  **Sev: High.**
- **C2. Нет gzip и нет `Cache-Control` для статики.** `grep gzip|Cache-Control|expires`
  по `infra/nginx/cmdb.conf` и `src/frontend/nginx.conf` — **0 совпадений**. Замер
  сборки: входной чанк **742.75 КБ / 243.22 КБ gzip**, суммарно JS в dist ≈ 1.73 МБ, а
  отдаётся несжатым и без `immutable` → первая загрузка платит ~1.7 МБ каждый раз, что
  конфликтует с бюджетом «поиск ≤ 0.5 с» на холодном старте. **Sev: High** (и самый
  дешёвый выигрыш в плане).
- **C3. `ErrorBoundary` не покрывает `/login` и страницу акта.** `AsyncBoundary`
  mounted только в `AppLayout.jsx:138-141`; `App.jsx:77` (`/login`) и
  `App.jsx:134-141` (`/ci/:id/act/:movementId`) — вне зоны, т.е. краш рендера даёт
  белый экран ровно на двух потоках (вход и печать акта). **Sev: Medium.**
- **C4. `message.*` — статический API antd.** `main.jsx:12-18` оборачивает только в
  `ConfigProvider` без `<App>`, поэтому все `message.error(...)` (30+ мест) живут вне
  контекста темы/локали — и это сломается/пойдёт мимо токенов при R4 (тёмная тема).
  **Sev: Medium.**
- **C5. `GlobalSearch` в критическом пути загрузки.** `AppLayout.jsx:25` импортирует
  его статически → antd Modal/Input/Tag входят в входной чанк для всех, включая login.
  **Sev: Medium.**
- **C6. Токен в `localStorage`, серверного logout нет.** `api.js:2-6`; в
  `routers/auth.py` только login/me/change-password → «выход» (`auth.jsx:38-41`)
  стирает локальную копию, токен живёт до 12 ч (`security.py:66`). Это же — отложенный
  пункт P2 `POST_AUDIT_IMPROVEMENT_PLAN.md` (Этап B, httpOnly-cookie). **Sev: High
  (security)** — в UI‑плане отмечается, но не чинится здесь.
- **C7. Английский в русском UI.** `SEVERITY_META` — `Disaster/High/Average/Warning/Info`
  (`status.js:12-17`, рендер в `Dashboard.jsx:205-207`, `CICard.jsx:556-559`);
  статусы синка — сырые `success/error/started/running` и `n.kind`
  (`Sync.jsx:140, 322`, при существующем `SYNC_STATUS_COLORS` в `status.js:77-83`, но
  **без русских меток**); дамп `JSON.stringify(lastResult.result)` прямо в `Alert`
  (`Sync.jsx:242`); `<title>CMDB Portal</title>` + placeholder‑favicon (`index.html:6`),
  `.logo` «CMDB Portal» (`AppLayout.jsx:81`), `BASE` в `useDocumentTitle.js:3`.
  **Sev: Medium.**
- **C8. `chunkSizeWarningLimit: 800`** (`vite.config.js:17`) заглушает сигнал: входной
  чанк 742 КБ формально «в норме». **Sev: Low.**

### ♿ A. Доступность (старый P3‑1, теперь — с конкретикой и блокирующими дефектами)

Инвентаризация: `grep aria-|role=|tabIndex|onKeyDown` по всему `src` — **2 совпадения**
на 7163 строк; `prefers-reduced-motion` — **0** в `src/`.

- **A1. Клавиатура не даёт ключевых действий.** Триггер меню пользователя —
  `<Space style={{cursor:'pointer'}}>` (`AppLayout.jsx:126-135`) → **выход из портала
  недоступен с клавиатуры вообще**. `<Typography.Link onClick>` без `href`
  (`Employees.jsx:144-148, 159-163`) → карточка сотрудника недостижима. Строки таблиц
  открываются только `onRow.onClick` (`CIList.jsx:314-317`, `ItAssets`) → нет
  Ctrl/среднего клика и tab-фокуса. Заголовок группы в `GroupedTable.jsx:69-81` — `div`
  без `role="button"`/`tabIndex`/`aria-expanded`. Узел графа `Topology.jsx:50-74` —
  кликабельный `div`. Результаты `GlobalSearch.jsx:221-248` — `div`'ы без
  `role=listbox/option` и `aria-activedescendant`, счётчик (`:188-195`) не в `aria-live`.
  **Sev: High.**
- **A2. Иконки‑безыменники.** Кнопки действия без `title`/`aria-label`:
  `Users.jsx:74-84`, `CITypes.jsx:136-144, 165-171`, `Licenses.jsx:364-376, 400-408`,
  `Settings.jsx:184` (в `Employees.jsx:188` `title` **есть** — внутри проекта уже
  рассогласование). `Switch` «Только активные» без подписи (`Employees.jsx:233-237`,
  `MovementJournal.jsx:172-176`). **Sev: Medium.**
- **A3. Формы.** Нет guard'а на закрытие заполненной формы нигде (5+ модалок,
  `Settings` — 5 форм): ESC/✕ молча тощают данные (`Employees.jsx:292-382`,
  `Users.jsx:131-220`). Email без format‑правила (`Employees.jsx:357`, `Users.jsx:200`),
  URL Zabbix без `type="url"` при обязательном HTTPS (`Settings.jsx:64`),
  `default_type_code` свободным текстом вместо Select (`Settings.jsx:81-83`),
  `managed_by` свободным текстом при автопривязке по точному ФИО на бэкенде
  (`CIFormModal.jsx:151-153` vs `ci.py:458-475`). Атрибуты `date`/`json` рисуются
  обычным `Input` (`CIFormModal.jsx:63-104`), хотя бэкенд их поддерживает
  (`ci.py:186`) → мусор в дата-атрибутах. **Sev: Medium.**
- **A4. Motion/fullscreen.** `Topology.jsx:194-208`: `requestFullscreen?.().catch(() => {})`
  — отказ молча, нет `aria-pressed` и `:fullscreen`‑CSS; анимации `.ci-node`
  (`index.css:42`) и `fitView` (`Topology.jsx:134`) не уважают `reduced-motion`.
  **Sev: Low–Medium.**

### 🎨 T. Дизайн-система (старые U15/U16, теперь измерено)

- **T1. Три источника цвета.** `index.css` — 25+ хардкорных hex'ов; `status.js` — hex
  для Progress/легенды/точек; antd‑токены для `Tag`. Плюс локальные литералы вне
  `status.js`: `Dashboard.jsx:26-29, 126`, `Licenses.jsx:31, 337, 348`,
  `Employees.jsx:175`, `Users.jsx:66`, `CITypes.jsx:123`, `Sync.jsx:321`. Без
  CSS custom properties и без `theme` в `ConfigProvider` (`main.jsx:14`) тёмная тема и
  брендирование физически невозможны. **Sev: Medium.**
- **T2. Дублирование справочников с бэкендом.** `GRAPH_TYPE_META` (`status.js:51-56`)
  vs `GRAPH_TYPE_CODES` (`ci.py:60`); `FIELD_TYPES` (`CITypes.jsx:21-28`) vs
  whitelist `ci.py:186`. Дрифт ничем не проверяется. **Sev: Low.**

---

## 11. Целевая архитектура UI‑слоя (контракты для Build)

Принцип: **не новые фичи, а замкнутый слой**, который невозможно обойти молча.
Библиотека (AntD 5), стек и REST+JWT не меняются.

### 11.1 Новые/изменённые примитивы (жёсткие сигнатуры)

```js
// api.js — добавить отмену и таймаут; обратно совместимо.
export async function api(path, {
  method = 'GET', body, auth = true, redirectOn401 = true,
  signal,            // AbortSignal — НОВЫЙ
  timeout = 20000,   // мс, авто-abort — НОВЫЙ
} = {});
// ApiError.status уже есть; добавить:
class ApiError extends Error { status; isValidation /* 422 */; }

// hooks/useAsyncList.js — ЕДИНСТВЕННЫЙ способ грузить список/сущность в страницу.
export function useAsyncList(fetcher, deps, { keepPrevious = false, onError } = {}) {
  // fetcher(signal) => Promise<data>; внутри: AbortController + seq-защита
  // (поздний ответ не пишется), loading/error/reload, снятие при unmount.
  return { data, loading, error, reload };
}

// hooks/useQueryState.js — единственный источник URL-состояния (уже есть, расширить).
// Поддержка: строки, числа, boolean, даты (transport = ISO), multiselect CSV.
const [state, setState, patch] = useQueryState({
  page: 1, page_size: 50, q: '', date_from: null, active_only: false, types: [],
});

// components/SearchSelect.jsx — вместо выгрузки page_size=200/500 в <Select>.
<SearchSelect url="/api/ci" qParam="q" label={(r) => `${r.name} (${r.id})`}
              valueKey="id" minChars={2} debounceMs={300} extraParams={{...}} />
// внутри: useDebouncedValue + useAsyncList + abort предыдущего запроса.

// components/DataTable.jsx — добавить обязательные props: loading(skeleton), error+onRetry,
// showTotal, scroll.x=max-content; убрать дубли пагинации из страниц.

// components/PageHeader.jsx — `title` обязателен (prop-types/дефолт-throw в dev).
// components/ExportButton.jsx — ходит на серверный export-эндпоинт, наследует sort/фильтры.

// lib/format.js — ЕДИНСТВЕННЫЕ форматы.
export const fmtDate = (v) => ...;          // DD.MM.YYYY
export const fmtDateTime = (v) => ...;      // DD.MM.YYYY HH:mm
export const toISODate = (d) => ...;        // transport: YYYY-MM-DD (для date-параметров)
export const toISODateTime = (d) => ...;    // transport: ISO с учётом локальной полуночи/UTC
// main.jsx: dayjs.extend(customParseFormat, utc, timezone) — иначе round-trip URL ломается.
```

### 11.2 Механизм принуждения (почему регресс больше не повторится)

1. **ESLint `no-restricted-syntax`** (dev-зависимость, в CI): запрет `import { Table }
   from 'antd'` вне `components/DataTable.jsx`; запрет `dayjs(...).format(` и
   `toISOString()` вне `lib/format.js`; запрет `destroyOnClose`; требование
   `title`/`aria-label` на кнопках без текста (правило `antd/no-...`-подобное, свой
   `local/*`-плейсинг).
2. **`ui_smoke`‑страж контрактов** (расширить `scripts/ui_smoke.mjs`): для каждого
   реестра asserts `Всего:` (showTotal), скелетон при загрузке, наличие кнопки
   «Повторить» при симулированной ошибке, синхронность фильтров с URL и **восстановление
   состояния после «назад»**.
3. **Тесты на путях отказа.** Сейчас smoke **структурно не может** поймать D1/D2/D5:
   нет ни одного теста с падающим запросом (тихий `catch` маскируется
   `console.warn`-перехватом в `ui_smoke.mjs:30`, а unhandled rejection не попадает в
   `onerror:108`). Добавить mock‑слой «сервер вернул 500/422» и проверять
   `ErrorState`+retry.
4. **Backend-контракт как тест.** `tests/test_api_contract.py`: каждый список отдаёт
   `total`, принимает `sort/order` по белому списку полей, дата-параметры — **только
   ISO**, ответ `graph` — ≤ `limit` узлов с флагом `truncated`.

```mermaid
flowchart TB
  subgraph Pages["Страницы (14)"]
    direction LR
    A["CIList / ItAssets / Employees / MovementJournal / Licenses / Users / Audit"]
  end
  subgraph Layer["Единый слой (обход запрещён lint'ом)"]
    UAL["useAsyncList<br/>abort + seq-guard + error/retry"]
    UQS["useQueryState<br/>URL = источник истины"]
    SS["SearchSelect<br/>серверный q + debounce"]
    DT["DataTable<br/>skeleton + showTotal + sort"]
    FMT["lib/format<br/>транспорт ISO, вывод DD.MM"]
  end
  subgraph Server["FastAPI"]
    LIST["списки: page,total,q,filters,sort"]
    GRAPH["/ci/graph?limit,root,depth"]
    EXPORT["GET /export → StreamingResponse CSV"]
  end
  A --> Layer --> Server
  LINT["ESLint no-restricted-syntax"] -.->|блокирует обход| Pages
  SMOKE["ui_smoke + test_api_contract"] -.->|проверяет отказ и контракты| Layer
```

---

## 12. План по этапам

Порядок: сначала **тихая потеря данных и сломанные сценарии**, затем принуждение
контрактов, затем масштаб, затем доставка/оболочка, затем a11y и тема. Каждый этап:
`npx vite build` + `node scripts/ui_smoke.mjs` (+ `UI_VIEWER=1`) + `make test` +
запись в `HANDOFF.md`. Все оценки — относительно текущей базы `main` @ `7a9b202`.

> ⚠️ **Перед стартом:** в рабочем дереве лежит незакоммиченная работа по безопасности
> (находки C‑1…C‑4, 211 passed). UI‑правки накладывать **поверх отдельного коммита**
> безопасности, иначе два потока правок сольются в один unverifiable diff.

### Этап R0 — «Остановка потери данных» (≈0.5–1 день) — без него всё остальное бессмысленно

> **Статус: выполнен (2026‑10‑14).** Все 6 задач. `make test` — **212 passed** (+1
> сентинел-тест D1); `vite build` — зелёная; `ui_smoke` admin + `UI_VIEWER=1` —
> ALL PASSED (Node требует `--experimental-vm-modules`). Живые проверки: D2 —
> ISO-диапазон журнала → `200`, старый формат `01.10.2026` → `422`; D1 — PATCH
> инженером с `***` не затирает ключ (`REAL-LIVE-KEY` сохранён, `purchase_qty`
> обновлён, ответ инженеру — по-прежнему маска); D4 — DELETE актива инженером →
> `403` (кнопка скрыта). Уточнения против плана: удаление в `Licenses` уже было
> за `isAdmin` — расхождение было только в `ItAssets`; D8 исправлен во **всех 11**
> вхождениях `destroyOnClose` (8 файлов), включая не попавшие в план `CICard` ×3,
> `ItAssets`, `CIFormModal`; добавлен `lib/format.js` (§11.1) — журнал переводит
> и показ дат на него.

| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| R0‑1 | **D1**: не слать `***`; на бэкенде трактовать `license_key="***"` как «без изменений» | `Licenses.jsx:44-70`, `assets.py:273-286` (по образцу `admin.py:175`) | тест: PATCH с `***` не меняет ключ; инженер видит «ключ скрыт» и не может его затереть |
| R0‑2 | **D2**: дата-параметры в ISO + плагины dayjs | `MovementJournal.jsx:64-65,82,159-169`, `main.jsx` (`customParseFormat`), `lib/format.js` | фильтр диапазона отдаёт 200 (не 422); после «назад» в URL `date_from=2026-10-01` пикер показывает **1 октября** |
| R0‑3 | **D3**: GET-ошибку показывать `ErrorState` с retry и **блокировать PUT**, пока форма не загружена | `Settings.jsx:28-93,249-339,344-443,448-497` (+ извлечение `SettingsCard`) | смоделированный 500 на GET → сохранение невозможно, ни одно поле не затирается пустотой |
| R0‑4 | **D4**: роль-гейт кнопок: удаление активов/лицензий только для `isAdmin` | `ItAssets.jsx:603-624`, `Licenses.jsx` | у `engineer` кнопка «Удалить» отсутствует; у `helpdesk` — только чтение |
| R0‑5 | **D5**: фильтр колонки «ПО» → серверный `software_id` в URL-состояние, убрать `slice(0,50)`/`onFilter` | `Licenses.jsx:304-305,482-489` | фильтр действует на весь объём, а не на страницу |
| R0‑6 | **D6/D7/D8**: `PageHeader title`, `e.message` вместо объекта, `destroyOnClose`→`destroyOnHidden` | `Licenses.jsx:418`, `MovementAct.jsx:50-57` + `ErrorState.jsx`, 5 файлов | заголовок виден; в баннере нет `Error:`; в консоли 0 deprecated-warning |

Оценка: **S×6**. Риск: низкий; каждый пункт проверяется отдельным тестом.

### Этап R1 — «Единый слой + принуждение» (≈1–2 дня)

> **Статус: выполнен (2026‑10‑14).** Все 8 задач. `npm run test:unit` — 9 passed
> (`api.test.js`: signal/timeout/422‑русский/401; `useAsyncList.test.jsx`: «быстрый
> A→B показан B», abort при смене deps/unmount, error+reload, AbortError‑не‑ошибка);
> `npm run lint` — 0 (стражи ниже); `make test` зелёный; `ui_smoke` admin + viewer —
> ALL PASSED с новыми шагами: контракт «Всего:» в 8 реестрах, негативный 500→retry,
> D2‑страж (ISO round‑trip), D5‑страж (software_id в запросе и URL), post‑back
> восстановление URL‑состояния, D1‑страж live на временных данных (PATCH инженером
> `***` → ключ цел), D4‑страж viewer. Уточнения: typeahead'ы CICard/RelModal/MoveModal
> прикрыты новым `hooks/useTypeaheadSearch.js` (R2‑3 лишь заменит их на SearchSelect);
> `history.back()` в jsdom no‑op — post‑back шаг перемонтирует по тому же URL;
> `.format(`/`toISOString(` вне `lib/format.js` сведены к 0 (fmtTime/fmtStamp/
> fmtDateTimeSec/toISODateTime); Dashboard «Обновлено в» пишется одним апдейтом с
> данными; EmployeeDrawer/InstallSwModal грузятся только при open (guard в fetcher).
> CI‑шаги lint/test:unit — в отдельном workflow‑коммите (PAT без `workflow` scope).

| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| R1‑1 | `api()` c `signal`/`timeout`; `ApiError.isValidation` | `api.js:15-56` | юнит: abort предыдущего запроса при новом; 422 несёт русское сообщение |
| R1‑2 | `useAsyncList` + перевод **всех** страниц с `cancelled`-самописцами и без guard'ов | new hook; `CICard.jsx:420-431`, `ItAssets.jsx:500-538`, `Dashboard.jsx:42-59`, `GlobalSearch.jsx:102-123`, `Topology.jsx:178-191`, `Licenses.jsx:240-262`, `Users`, `CITypes`, `Sync`, `Settings`, `Employees`, `MovementJournal` | 0 мест с `setState` после await без guard'а; тест «быстрый A→B: показан B» |
| R1‑3 | Убрать хенд-ролл URL: `Employees.jsx:58-75` и `MovementJournal.jsx:36-53` → `useQueryState` | `hooks/useQueryState.js` + 2 страницы | дубль `updateParams` удалён; drawer/модалка — состояние в URL (`?emp_id=`, `?act=`) |
| R1‑4 | Перевод 9 реестров на `DataTable` (включая вложенные таблицы `CITypes`, drawer `Employees`, софт-таблицу `Licenses`) | `DataTable.jsx` + pages | 0 прямых `import { Table } from 'antd'` вне `DataTable.jsx`; везде skeleton + `Всего:` + `scroll.x` |
| R1‑5 | Стражи: ESLint `no-restricted-syntax` (Table, dayjs-format, destroyOnClose), локальные правила | new `eslint.config.js` (dev-deps) + CI | нарушение правила ломает `npm run lint` → PR не собирается |
| R1‑6 | `ui_smoke`: failure-path (500/422), date-filter, back-navigation, role-gating, contract-asserts | `scripts/ui_smoke.mjs` | smoke падает, если вернуть D1/D2/D5; новые экраны покрыты интеракциями, а не только presence |
| R1‑7 | Единый стиль модалок: `form.submit()+onFinish`, убрать `validateFields()` без catch и мёртвый `stopPropagation` | `CITypes.jsx:139-143,251-259,323-331` | 0 unhandled rejection при невалидной форме |
| R1‑8 | Исправить утечку `__options` (`preserve=false`) | `CITypes.jsx:376-384`, `saveAttr:75-84` | смена типа поля на не-select очищает `options` в payload |

Оценка: **M×8**. Это самый «скучный» и самый важный этап: он лечит первопричину §9.1.

### Этап R2 — «Масштаб 5000 КЕ» (≈2–4 дня, фронт + бэк)

> **Статус: выполнен (2026‑10‑14).** Все 8 задач. Бэк: `biztime.py`
> (бизнес-зона/календарные окна), `export.py` (стрим CSV: BOM `;`, экранирование
> формул), graph `limit=500/root/depth/truncated/total`, grouped-эндпоинты
> (`row_number()`, cap на группу + честные total), sort/q-whitelists у
> software/licenses/movements/audit, alarms `limit(200)`, `license_alerts` на
> SQL-агрегатах (дефицит — строка на ПО). Фронт: `SearchSelect` (серверный
> поиск, debounce+abort) во все пикеры (200/500-дамп удалены, `software_name`
> в строке лицензии, вкладка «ПО» серверно), серверный экспорт (`downloadCsv`,
> Blob+data-URL фолбэк), группировка через /grouped («Показать все»,
> пагинация 25/группу, стабильные колбэки), `apiAll` параллельный, сортеры
> журнала, даты лицензий date-only + diff по полночам, visibilitychange-пауза.
> Приёмка: `tests/test_api_contract.py` (12), vitest SearchSelect (10 символов
> → ≤2 запроса; in-flight abort), smoke: полный TTI графа 343 мс ≤ 1500,
> экспорт наследует sort, grouped-запросы; pytest 224, lint 0, vitest 14,
> ui_smoke admin+viewer ALL PASSED.


| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| R2‑1 | Граф: `limit`/`root`/`depth` + `truncated` на бэкенде; на фронтe — cap узлов, раскладка в `requestIdleCallback`/воркере либо ленивая, ограничение по умолчанию (напр. 500 узлов) и явный баннер «показаны не все» | `ci.py:230-291`, `Topology.jsx:212-233,245` | граф 5000 КЕ: клиентский TTI ≤ 1.5 с измеряется **полностью** (new perf-assert в smoke), а не только `build_ms` |
| R2‑2 | `SearchSelect`: серверный поиск вместо `page_size=200/500` во всех пикерах | `ItAssets.jsx:201-206,302-307,372-379`, `Settings.jsx:112`, `CICard.jsx:179`, `Licenses.jsx:241` | присоединение КЕ с id>200 возможно из карточки актива; ни в одном `<Select>` нет выгрузки >50 строк |
| R2‑3 | Debounce+abort на `Select.onSearch` в `RelModal`/`MoveModal` | `CICard.jsx:78-93,148,282-304,372` | на 10 набранных символах ≤ 3 запроса (замер в тесте) |
| R2‑4 | Серверный CSV-export (streaming, наследует фильтры **и сортировку**), вместо `apiAll`+data: URL; Blob; экранирование формул | `api.js:60-72`, `CIList.jsx:114-145`, `ItAssets.jsx:457-498`, `utils/csv.js`, new backend route | файл = полный отфильтрованный набор (не 2000), порядок = видимый, `=1+2` не исполняется в Excel |
| R2‑5 | Группировка: параллельная/серверная донастройка вместо последовательного `apiAll`; пагинация или виртуализация в `GroupedTable`; стабильный `groupKey` (`useCallback`), явный индикатор обрезки | `api.js:60-72`, `CIList.jsx:292`, `GroupedTable.jsx:18-26,69-95` | режим «группой» на 5000 КЕ не блокирует тред; DOM-страницы ограничены |
| R2‑6 | Бэкенд-паритет списков: `sort/order` для `software`/`licenses`/`movements`/`audit`, `q` для `licenses`/`audit`; `limit` на alarms в `get_ci` | `assets.py:40-68,190-237`, `movements.py:21-89`, `audit.py:14-45`, `ci.py:412-414` | `test_api_contract.py` зелёный; ни один реестр не сортируется «только по имени» |
| R2‑7 | Часовые пояса дат в форме лицензий: transport через `toISODateTime` (+плагины dayjs), сверка окна «истекающих» с сервером | `Licenses.jsx:59-62,347-352`, `assets.py:210-214,422` | лицензия «сегодня» имеет одинаковый статус на фронте и бэкенде (+тест на MSK+3) |
| R2‑8 | Дашборд: не гонять `license_alerts` со всей таблицей на каждый запрос; `visibilitychange`-пауза интервала | `dashboard.py`, `assets.py:391-429`, `Dashboard.jsx:42-59,68-71` | 10 клиентов не дают N×full-scan в минуту; интервал не тикает в фоновой вкладке |

Оценка: **L×4, M×4**. Требует миграций/правок бэкенда — согласовать с
`POST_AUDIT_IMPROVEMENT_PLAN.md` Этап D (импорт/производительность), конфликта нет.

### Этап R3 — «Оболочка, сессия, доставка» (≈1 день, почти всё — конфиг)

> **Статус: выполнен (2026‑10‑14).** Все 6 задач. nginx: gzip + `map`-кэш
> (`/assets/*` immutable год, остальное no-store) — приёмка curl'ом на origin и
> через TLS (304 по ETag тоже); 401 — soft-событие `cmdb:unauthorized` вместо
> `location.assign`, `RequireAuth` сохраняет `state.from`, логин возвращает на
> диплингк; boundary над `BrowserRouter` (краш /login и /act — экран
> восстановления); antd `<App>` + ~90 вызовов `message.*` → `App.useApp()` и
> ESLint-страж на статический `message`; `GlobalSearch`+`AppLayout` → lazy,
> `vendor-react` чанк, честный `chunkSizeWarningLimit: 500` — входной чанк
> 245.5 → 111.4 КБ gzip (−55%); русские title/логин/лого + `favicon.svg`
> (+`COPY public` в Dockerfile). юнит api.test переписан под событие; smoke —
> шаги «истёкшая сессия → возврат» и «русская вкладка». pytest 224, lint 0,
> vitest 14, ui_smoke admin+viewer — ALL PASSED.


| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| R3‑1 | gzip + `Cache-Control: public,max-age=31536000,immutable` для `/assets/*` (хэш в имени) и `no-cache` для `index.html` | `src/frontend/nginx.conf`, `infra/nginx/cmdb.conf` | `curl -I -H 'Accept-Encoding: gzip'` → `Content-Encoding: gzip`; повторная загрузка отдаёт 304/из кэша |
| R3‑2 | Вернуть redirect-back: `RequireAuth` → `<Navigate to="/login" state={{from: location}}/>`; 401 в `api.js` — soft-роут + сохранение пути, без `location.assign` | `App.jsx:55-70`, `api.js:30-34`, `Login.jsx:22` | диплинк `/ci/123` при истёкшей сессии возвращает **на карточку**; без полной перезагрузки SPA |
| R3‑3 | `AsyncBoundary` выше по дереву: общий wrapper над `BrowserRouter` (покрывает `/login` и `/act`) | `App.jsx:71-148`, `main.jsx` | краш на login и на печати акта → экран «Повторить», не белый лист |
| R3‑4 | `ConfigProvider` + antd `<App>`; `message` через `useApp()` | `main.jsx:12-18`, 30+ вызовов `message.*` | 0 статических `message.*`; уведомления наследуют тему (подготовка к R4‑2) |
| R3‑5 | Код-сплитting: `GlobalSearch` → `lazy`, чанк-стратегия (`manualChunks` для react/antd), вернуть честный `chunkSizeWarningLimit` | `AppLayout.jsx:25`, `vite.config.js:12-17` | входной чанк (gzip) ↓ ≥ 30% от 243 КБ; на `/login` не грузятся Modal-зависимости поиска |
| R3‑6 | Бренд/локаль: `<title>` и `document.title` BASE на русском, favicon, `meta description`/`theme-color` | `index.html:6`, `AppLayout.jsx:81`, `useDocumentTitle.js:3` | вкладки и шапка — русские, иконка присутствует |

Оценка: **S×3, M×3**. R3‑1 — самый дешёвый выигрыш по скорости во всём плане.

### Этап R4 — «a11y, тема, формы, мобильность» (перенос старого P3 + новые находки, ≈2–3 дня)

> **Статус: выполнен (2026‑10‑14).** Все 8 задач (= старый P3 + U13 + A‑находки).
> `utils/a11y.js::activatable` — строки CIList/ItAssets/Employees, заголовки
> групп (role=button+aria-expanded, Enter), узел топологии (data.onOpen→Enter),
> триггер меню пользователя — `<Button>` (раньше выход был недостижим с
> клавиатуры); GlobalSearch — listbox/option/aria-activedescendant + счётчик
> `aria-live`. Иконки-кнопки и Switch — все с доступными именами; smoke-страж
> `assertNamedButtons` (0 безымянников на 7 экранах). `index.css` — CSS-токены
> `:root`/`[data-theme=dark]` вместо hex; тема — `ConfigProvider`+algorithm в
> `App.jsx` (переехал из main), переключатель в шапке, localStorage+data-theme.
> Формы: `useDirtyClose` (8 модалок спрашивают «Закрыть без сохранения?»),
> email/url-native инпуты, Select `default_type_code`, `managed_by` —
> SearchSelect-`free` (ФИО из справочника + ручной ввод), атрибуты date/json —
> DatePicker/JSON-редактор + серверная валидация. Метки: severity/статусы
> синка/kind — русские, JSON-дамп в Alert → `fmtSyncResult`. reduced-motion +
> `:focus-visible` + объяснённый отказ фуллскрина. Мобильность: login-card
> `min()`, отступы ≤576px, `--cmdb-graph-h`. **R4‑8: `GET /api/ci/meta`** —
> имена граф-типов из `CIType.name` (переименование типа видно легенде без
> правки фронта — закреплено тестом), `EDGE_TYPE_META`/`FIELD_TYPE_LABELS` —
> единый источник; локальные словари — фолбак. pytest **226** (+2 contract),
> lint 0, vitest 14, smoke admin+viewer — ALL PASSED (шаги 13a…13g). Честный
> хвост: Lighthouse ≥90 и 360px — ручной браузерный аудит (нет Chrome в
> окружении; семантика/клавиатура покрыты smoke).


| ID | Задача | Файлы | Приёмка |
|---|---|---|---|
| R4‑1 | Клавиатура и семантика: меню пользователя → `Dropdown+Button`; строки таблиц → `tabIndex`/Enter + `<a>`-семантика; `GroupedTable`-заголовки → `role="button"`+`aria-expanded`; узел графа и результаты ⌘K → `role=option`/`aria-activedescendant`; переключение через «только чтение» — фокус-ловушка в модалках | `AppLayout.jsx:126-135`, `CIList/ItAssets`, `GroupedTable.jsx:69-81`, `Topology.jsx:50-74`, `GlobalSearch.jsx:221-248` | **полный сценарий без мыши**: вход → поиск → карточка → акт → выход; Lighthouse a11y ≥ 90 на Login/CIList/Employees |
| R4‑2 | Доступные имена: `title`+`aria-label` на всех иконках-кнопках и `Switch` | `Users/CITypes/Licenses/Settings/Employees/MovementJournal` | 0 кнопок без имени; smoke проверяет по accessible-name (сейчас — не может) |
| R4‑3 | Токены вместо hex: CSS custom properties + `theme` в `ConfigProvider`, метки/цвета статусов только из `status.js`, тёмная тема с переключателем в шапке | `index.css`, `status.js`, `main.jsx`, `AppLayout.jsx` | палитра меняется в одном месте; dark theme не ломает читаемость (AA) |
| R4‑4 | Формы: guard незакрытой заполненной формы, `type=email`/`type=url`, Select для `default_type_code` и `managed_by` (по ФИО из справочника), `DatePicker`/JSON-редактор для атрибутов `date`/`json` | `CIFormModal.jsx:63-104,151-153`, `Settings.jsx:64,81-83`, модалки | нельзя потерять введённое молча; date-атрибут хранится валидной датой |
| R4‑5 | Локализация меток: русские `SEVERITY_META`, метки статусов синка + `kind`, убрать JSON-дамп в `Alert`, единый формат дат через `lib/format` | `status.js:12-17,77-83`, `Sync.jsx:140,242,322` | в UI нет латинских статусов и «сырых» JSON; 0 вызовов `.format(` вне `lib/format.js` |
| R4‑6 | Motion/fullscreen: `prefers-reduced-motion` для `.ci-node`/`fitView`, явная ошибка и `aria-pressed` на фуллскрин | `index.css:42`, `Topology.jsx:134,194-208` | при reduced-motion анимаций нет; отказ фуллскрина объяснён |
| R4‑7 | Мобильность: `Login` 380px → адаптив, `Content margin`, таблицы (уже `scroll.x`), топология `calc(100vh - 140px)` | `Login.jsx:29`, `AppLayout.jsx`, `index.css`, `Topology.jsx` | 360px — без горизонтального скролла оболочки |
| R4‑8 | Синхронизация справочников фронт↔бэк (`GRAPH_TYPE_META`, `FIELD_TYPES`) — единый источник (эндпоинт мета или генерация) | `status.js:51-56` vs `ci.py:60`, `CITypes.jsx:21-28` vs `ci.py:186` | добавление типа на бэкенде появляется в легенде/фильтре без правки фронта |

Оценка: **M×8**. После R4 закрывается и старый этап **P3** плана от 2026‑10‑12.

---

## 13. Соответствие старому плану (что наследуется)

| Старый пункт | Статус | Куда попал в Раунде 2 |
|---|---|---|
| P3‑1 a11y | ❌ не сделано (2 `aria` на весь src) | **R4‑1, R4‑2** |
| P3‑2 токены/тёмная тема | ❌ (`ConfigProvider` только локаль) | **R4‑3**, готовится через **R3‑4** |
| P3‑3 формы | ❌ | **R4‑4**, частично **R1‑7** |
| P3‑4 формат даты + русские severity | ❌ (метки англ., транспорт дат — **D2/R2‑7**) | **R4‑5** |
| P3‑5 адаптивность | ❌ | **R4‑7** |
| U13 focus-стили/reduced-motion | ❌ | **R4‑6** |
| U18 управление колонками | ❌ | отложено (см. §15) |

---

## 14. Метрики приёмки Раунда 2

- **Дефекты:** 0 тихих путей потери данных (D1 закрыт тестом); 0 функций, возвращающих 422
  из штатного UI (D2).
- **Контракты (главная метрика регресса):** `import { Table } from 'antd'` — 0 мест вне
  `DataTable.jsx` (сейчас 10+ в 9 файлах); `useQueryState` — 100% реестров (сейчас 1/9);
  `useAsyncList` — 100% загрузок (сейчас guard'ы в 3 из ~14); `title` в `PageHeader` — 14/14.
- **Линт:** `npm run lint` с локальными правилами — 0 нарушений, включён в CI.
- **Smoke:** ≥ 1 негативный сценарий (500/422 → `ErrorState`+retry) на каждый реестр;
  проверено восстановление состояния после «назад»; сценарий «без мыши» пройден.
- **Масштаб (5000 КЕ):** граф — полный клиентский TTI ≤ 1.5 с (замер включая dagre+render);
  группировка и экспорт — без блокировки UI; в `<Select>` нет выгрузок > 50 строк.
- **Доставка:** первый payload (gzip) ↓ ≥ 30% от 243 КБ входного чанка; статика с
  `immutable`; повторный визит — из кэша.
- **a11y:** Lighthouse ≥ 90 (Login, CIList, Employees, Topology); контраст AA в обеих темах.
- **Регрессии:** `make test` (сейчас **211 passed**) — без падений; `ui_smoke` admin+viewer — ALL PASSED.

---

## 15. Что НЕ делаем (YAGNI этого раунда)

- Не меняем стек/библиотеку, не вводим Redux/Zustand и не переписываем топологию.
- Не делаем SSR/Next, i18n-фреймворк, виртуализацию antd-таблиц «на всякий случай»
  (виртуализация нужна только если R2‑5 не упрётся в пагинацию).
- Не трогаем httpOnly-cookie/refresh-токены — это **Этап B** `POST_AUDIT_IMPROVEMENT_PLAN.md`
  и находка C6; в UI-плане только зафиксировано, чтобы не смешивать потоки.
- Не добавляем новые фичи (drag-n-drop, saved views, колонки-конфиг) до закрытия R0–R1:
  сначала перестать терять данные и обходить контракты.
- Управление колонками (старое U18) — сознательно отложено до R4+ как не блокирующее.

---

## 16. Резюме для агентов Plan и Build

- **Первое действие:** закоммитить незакоммиченную безопасность (C‑1…C‑4, 211 passed),
  затем от неё ветвить UI‑этапы. Не смешивать потоки в одном коммите.
- **Порядок этапов строгий:** R0 (потеря данных/422) → R1 (единый слой + принуждение) →
  R2 (масштаб) → R3 (оболочка/доставка) → R4 (a11y/тема/формы). R0 и R1 — обязательны,
  они дешевле и лечат первопричину (§9.1).
- **Точки синхронизации с бэкендом (R0‑1, R2‑1, R2‑4, R2‑6, R2‑7, R2‑8, R4‑8):**
  правки в `assets.py`, `ci.py`, `movements.py`, `audit.py`, `dashboard.py` + миграций
  не требуется (кроме индексов под `sort`/`q` — проверить `models.py:132-157`, при
  добавлении сортировки по `attributes->>'ip'` нужен выражающий индекс).
- **Фиксированные контракты для Build:** §11.1 — сигнатуры `useAsyncList`,
  `api({signal})`, `SearchSelect`, `lib/format`, обязательный `title` у `PageHeader`;
  `dayjs.extend(customParseFormat, utc, timezone)` — обязателен, иначе R0‑2/R2‑7 не живут.
- **Anti-regression обязателен в R1‑5/R1‑6:** без ESLint-стража и негативных smoke-сценариев
  этап R4 и будущие экраны снова обойдут слой (исторический прецедент: Employees,
  MovementJournal, Licenses).
- **Проверка на каждом шаге:** `npx vite build`; `node scripts/ui_smoke.mjs` и
  `UI_VIEWER=1 UI_USER=helpdesk node scripts/ui_smoke.mjs`; `make test`;
  `npm run lint`. Не трогать: `POST_AUDIT_IMPROVEMENT_PLAN.md`, `SECURITY_REMEDIATION_PLAN.md`,
  миграции, dev-данные (реальный актив `it_asset id=3`).
- **Критерий «done» этапа:** сборки/smoke/тесты/линт зелёные, метрики §14 по этапу
  достигнуты, новый сценарий покрыт smoke, `HANDOFF.md` обновлён.
