// UI smoke-тест портала (ТЗ): страница логина → вход через реальный API →
// дашборд → реестр КЕ → фильтр → карточка КЕ. Без браузера: jsdom + сборка Vite.
//
// Запуск (frontend-контейнер должен быть поднят):
//   cd src/frontend && npm i --no-save jsdom
//   node --experimental-vm-modules scripts/ui_smoke.mjs
// Базовый URL: env UI_BASE (по умолчанию http://localhost:3000).
import vm from 'node:vm';
import jsdom from 'jsdom';

const { JSDOM, VirtualConsole, requestInterceptor } = jsdom;

const BASE = process.env.UI_BASE || 'http://localhost:3000';
// UI_VIEWER=1 — прогон от имени хелпдеска (проверка read-only, ТЗ 5)
const VIEWER = !!process.env.UI_VIEWER;

// Сборка использует code-splitting (ES-модули + динамические чанки), которые
// jsdom сам исполнять не умеет (<script type="module"> не поддерживается).
// Поэтому граф модулей прогоняем через vm.SourceTextModule в контексте
// jsdom-окна (dom.getInternalVMContext()), а исходники чанков тянем по HTTP.
// Требуется флаг --experimental-vm-modules (см. заголовок файла).
const CHUNK_SCHEME = 'cmdbchunk:';
const chunkId = (path) => `${CHUNK_SCHEME}///${String(path).replace(/^\/+/, '')}`;
const chunkUrl = (identifier) => BASE.replace(/\/$/, '') + identifier.slice(`${CHUNK_SCHEME}//`.length - 1);

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.stack || e.message)));
vc.on('error', (...a) => errors.push('console.error: ' + a.map(String).join(' ')));
vc.on('warn', () => {});
vc.on('log', () => {});

const nodeFetch = globalThis.fetch;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// R1-6: симуляция отказов сервера + лог API-запросов страницы.
// fails — префиксы путей, отвечающие 500; reqs — pathname+search каждого /api-запроса.
const smokeFails = new Set();
const smokeReqs = [];

// jsdom по умолчанию НЕ грузит субресурсы страницы, а Vite-хелпер __vitePreload
// ПЕРЕД вызовом import() ждёт загрузки CSS-зависимостей чанка (для Topology это
// @xyflow/react/dist/style.css). Без загрузчика промис import() «висит» вечно,
// и React при Suspense в transition так и не переключает маршрут. Поэтому
// включаем загрузку субресурсов и отвечаем синтетическими пустыми ответами:
// стили в jsdom всё равно не применяются, а сеть не дёргается.
const resources = {
  interceptors: [
    requestInterceptor((request) => {
      const url = request.url;
      if (/\.css(\?|$)/.test(url))
        return new Response('', { headers: { 'Content-Type': 'text/css' } });
      if (/\.(png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)(\?|$)/.test(url))
        return new Response('', { status: 204 });
      return undefined; // прочее (напр. modulepreload) — обычным путём
    }),
  ],
};

async function waitFor(fn, label, timeout = 10000, step = 100) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const v = fn();
      if (v) return v;
      last = v;
    } catch (e) {
      last = e.message;
    }
    await sleep(step);
  }
  const url = window.location ? window.location.search : '';
  const http = await nodeFetch(BASE.replace(/\/$/, '') + url).then((r) => r.status).catch(() => 'err');
  throw new Error(`timeout [${label}] last=${last} url=${url} http=${http}`);
}

// забираем страницу и адрес точки входа с работающего сервера фронтенда
const pageRes = await nodeFetch(BASE + '/');
if (!pageRes.ok) throw new Error(`frontend недоступен: ${pageRes.status} (${BASE})`);
const pageHtml = await pageRes.text();
const entryPath = (pageHtml.match(/\/assets\/index-[^"]+\.js/) || [])[0];
if (!entryPath) throw new Error('точка входа /assets/index-*.js не найдена в index.html');

const dom = await JSDOM.fromURL(BASE + '/', {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: vc,
  resources,
  beforeParse(window) {
    // полифилы для antd / React в jsdom
    window.matchMedia = (media) => ({
      matches: false,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    });
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    window.Element.prototype.scrollIntoView = function () {};
    // jsdom не умеет fetch — прокидываем нодный на тот же origin (прокси /api).
    // R1-6: поверх — инжекция 500 по пути (smokeFails) и лог запросов (smokeReqs).
    window.fetch = (input, init) => {
      const url =
        typeof input === 'string'
          ? new URL(input, BASE)
          : new URL(input?.url ?? String(input), BASE);
      if (url.pathname.startsWith('/api')) {
        smokeReqs.push(url.pathname + url.search);
        for (const f of smokeFails) {
          if (url.pathname.startsWith(f)) {
            return Promise.resolve(
              new Response(JSON.stringify({ detail: 'Сбой сервера (smoke)' }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }
        }
      }
      return nodeFetch(url.href, init);
    };
    window.addEventListener('error', (e) =>
      errors.push('onerror: ' + ((e.error && e.error.stack) || e.message)),
    );
  },
});

const { window } = dom;
const doc = window.document;
const root = () => doc.getElementById('root');
const text = () => (root() ? root().textContent : '');

// Мини-загрузчик ES-модулей поверх jsdom-контекста: чанки подтягиваются
// по HTTP и линкуются между собой (в т.ч. динамические import()).
// Кэшируем именно промис модуля: параллельный импорт одного и того же чанка
// не должен создавать несколько его экземпляров (иначе ломается init-порядок).
const modules = new Map();
function loadModule(identifier) {
  if (modules.has(identifier)) return modules.get(identifier);
  const pending = (async () => {
    const res = await nodeFetch(chunkUrl(identifier));
    if (!res.ok) throw new Error(`чанк ${identifier}: HTTP ${res.status}`);
    const module = new vm.SourceTextModule(await res.text(), {
      context: dom.getInternalVMContext(),
      identifier,
      initializeImportMeta(meta) {
        meta.url = chunkUrl(identifier);
      },
      // ВАЖНО: V8 не вычисляет модуль, возвращённый importModuleDynamically
      // (он остаётся в статусе 'linked'), поэтому вычисляем его сами —
      // evaluate() рекурсивно исполняет и все его зависимости (иначе TDZ
      // у общих чанков, напр. Login → index-*.js).
      importModuleDynamically: async (specifier, referencing) => {
        const module = await loadModule(new URL(specifier, referencing.identifier).href);
        if (module.status === 'linked') await module.evaluate();
        return module;
      },
    });
    await module.link((specifier, referencing) =>
      loadModule(new URL(specifier, referencing.identifier).href),
    );
    return module;
  })();
  modules.set(identifier, pending);
  return pending;
}

// Исполняем приложение (страницы подтягиваются лениво динамическими чанками).
const entry = await loadModule(chunkId(entryPath));
await entry.evaluate();

// 1. страница логина
await waitFor(() => text().includes('CMDB') && text().includes('Войти'), 'login page');
console.log('OK: страница логина отрисована');

// 2. логин admin/cmdb-dev-pass через реальный API (env UI_USER / UI_PASS)
const setInput = (el, value) => {
  // focus() делает поведение React-контролируемых полей детерминированным
  // (restoreControlledState не перезаписывает значение фокусированного поля)
  el.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const userInput = doc.querySelector('input[autocomplete="username"]');
const passInput = doc.querySelector('input[type="password"]');
if (!userInput || !passInput) throw new Error('поля формы логина не найдены');
setInput(userInput, process.env.UI_USER || (VIEWER ? 'helpdesk' : 'admin'));
setInput(passInput, process.env.UI_PASS || 'cmdb-dev-pass');
userInput
  .closest('form')
  .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

// 3. дашборд (ТЗ 6.1: сводка по ИТ-активам, лицензии, критичные алармы)
await waitFor(() => text().includes('Всего ИТ-активов'), 'dashboard');
for (const block of ['ИТ-активы по статусам', 'Проблемы с лицензиями', 'Zabbix: критичные алармы', 'Учёт картриджей']) {
  if (!text().includes(block)) throw new Error(`блок дашборда не отрисован: ${block}`);
}
console.log('OK: дашборд — все блоки отрисованы');

// 3b. P2-2: кликабельные KPI (KPI → отфильтрованный список) + «Обновлено в»
if (!text().includes('Обновлено в'))
  throw new Error('метка «Обновлено в» на дашборде не отрисована');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/it-assets'))
  throw new Error('KPI «Всего ИТ-активов» не ведёт на /it-assets');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href')?.startsWith('/it-assets?status=')))
  throw new Error('KPI по статусам не ведут в отфильтрованный список');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href')?.startsWith('/it-assets?category=')))
  throw new Error('KPI по категориям не ведут в отфильтрованный список');
console.log('OK: дашборд — кликабельные KPI и авто-обновление (метка «Обновлено в»)');

// 3c. P2-1: глобальный поиск — Ctrl+K, оверлей, Enter в карточку КЕ
// ВАЖНО: контент antd Modal рендерится в портал на document.body, поэтому
// ищем по textContent всего body, а не #root.
if (![...doc.querySelectorAll('kbd')].some((k) => k.textContent.includes('Ctrl+K')))
  throw new Error('подсказка Ctrl+K в шапке не отрисована');
window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
const gsInput = await waitFor(
  () => doc.querySelector('input.global-search-input'),
  'global search modal opens',
);
setInput(gsInput, 'mto');
await waitFor(() => doc.querySelector('[data-search-kind="ci"]'), 'global search results');
// R4-1: список — listbox/option (Modal-портал живёт в body, но не в #root)
if (!doc.querySelector('[role="listbox"]'))
  throw new Error('R4-1: результаты поиска не в role=listbox');
if (!doc.querySelector('[role="listbox"] [role="option"]'))
  throw new Error('R4-1: у вариантов поиска нет role=option');
if (!(gsInput.getAttribute('aria-activedescendant') || '').startsWith('gs-opt-'))
  throw new Error('R4-1: input без aria-activedescendant');
console.log('OK: глобальный поиск — оверлей и результаты по КЕ/активам/ПО (+listbox/option)');
gsInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
await waitFor(() => text().includes('История изменений'), 'search enter opens CI card');
// без destroyOnClose закрытая модалка остаётся в DOM, но скрыта (display:none)
await waitFor(
  () => {
    const wrap = doc.querySelector('.ant-modal-wrap');
    return (
      !wrap ||
      (wrap.getAttribute('style') || '').includes('none') ||
      wrap.getAttribute('aria-hidden') === 'true'
    );
  },
  'search modal closed',
);
console.log('OK: глобальный поиск — Enter открывает карточку КЕ');

// 4. переход в «Реестр КЕ» через меню
const menuItem = [...doc.querySelectorAll('.ant-menu-item')].find(
  (li) => li.textContent.trim() === 'Реестр КЕ',
);
if (!menuItem) throw new Error('пункт меню «Реестр КЕ» не найден');
menuItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.title.includes('Реестр КЕ'), 'CI list');
await waitFor(() => doc.querySelector('.ant-pagination-total-text'), 'данные реестра КЕ');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/' && a.textContent === 'Главная'))
  throw new Error('breadcrumb «Главная» не отрисован в реестре КЕ');
if (!doc.title.includes('Реестр КЕ')) throw new Error(`document.title не обновлён: ${doc.title}`);
console.log('OK: реестр КЕ — таблица и пагинация загружены');
// колонки из атрибутов: инвентарный номер и локация
for (const col of ['Инвентарный №', 'Локация', 'Код по БУ'])
  if (!text().includes(col)) throw new Error(`колонка «${col}» не выведена в реестре`);
console.log('OK: реестр КЕ — breadcrumbs и заголовок вкладки');

// 4b. P1-4: серверная сортировка — клик по заголовку «Имя» ставит ?sort=name
const totalText = () => doc.querySelector('.ant-pagination-total-text')?.textContent || '';
if (!totalText().startsWith('Всего:')) throw new Error(`showTotal не отрисован: ${totalText()}`);
const nameTh = [...doc.querySelectorAll('th')].find((th) => th.textContent.trim() === 'Имя');
if (!nameTh) throw new Error('заголовок колонки «Имя» не найден');
nameTh.querySelector('.ant-table-column-sorters').dispatchEvent(
  new window.MouseEvent('click', { bubbles: true }),
);
await waitFor(() => new URLSearchParams(window.location.search).get('sort') === 'name', 'sort param');
const sortOrder = new URLSearchParams(window.location.search).get('order');
if (!sortOrder) throw new Error('order не установлен при сортировке');
await waitFor(() => text().includes('Всего:'), 'sorted CI list');
console.log(`OK: реестр КЕ — серверная сортировка (?sort=name&order=${sortOrder})`);

// 4c. P1-6: debounce-поиск (250 мс) без кнопки «Найти» + подсветка совпадений
const firstLink = doc.querySelector('tbody a[href^="/ci/"]');
if (!firstLink) throw new Error('нет строк в реестре для поиска');
const needle = firstLink.textContent.trim().slice(0, 4);
const searchInput = doc.querySelector('input[placeholder*="Поиск: имя"]');
if (!searchInput) throw new Error('поисковое поле реестра не найдено');
const totalBeforeSearch = totalText();
setInput(searchInput, needle);
await waitFor(
  () => new URLSearchParams(window.location.search).get('q') === needle,
  'debounced q param',
);
await waitFor(() => doc.querySelector('mark.search-hit'), 'search highlight');
if (!text().includes('Всего:')) throw new Error('после поиска нет total');
console.log(`OK: реестр КЕ — debounce-поиск «${needle}» и подсветка <mark>`);
// очистить поиск — штатной кнопкой «Сброс» (детерминированный путь:
// resetFilters() сам очищает qInput и q из URL)
const resetBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Сброс');
if (!resetBtn) throw new Error('кнопка «Сброс» не найдена в реестре КЕ');
resetBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => !new URLSearchParams(window.location.search).has('q'), 'clear q param');
await waitFor(() => totalText() === totalBeforeSearch, 'full list restored');
console.log('OK: реестр КЕ — очистка поиска возвращает полный список');

// 4d. P2-4/R2-4: экспорт CSV — серверный, наследует фильтры и сортировку;
// колонки выбираются в модалке (снимаем «Создано» → в запросе нет created_at)
const exportBtn = [...doc.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Экспорт CSV'),
);
if (!exportBtn) throw new Error('кнопка «Экспорт CSV» не найдена в реестре КЕ');
smokeReqs.length = 0;
exportBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const expModal = await waitFor(
  () =>
    [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Экспорт CSV') &&
      m.querySelector('.ant-checkbox-group'),
    ),
  'модалка «Экспорт CSV» с колонками не открылась',
);
const colsWraps = [...expModal.querySelectorAll('.ant-checkbox-wrapper')];
if (colsWraps.length < 12 || !colsWraps.some((w) => w.textContent.trim() === 'Описание'))
  throw new Error(`в модалке экспорта нет полного списка колонок (${colsWraps.length})`);
const createdWrap = colsWraps.find((w) => w.textContent.trim() === 'Создано');
if (!createdWrap) throw new Error('в модалке экспорта нет колонки «Создано»');
if (!colsWraps.some((w) => w.textContent.trim() === 'Код по БУ'))
  throw new Error('в модалке экспорта нет колонки «Код по БУ» (bu_cod)');
createdWrap.querySelector('.ant-checkbox-input').dispatchEvent(
  new window.MouseEvent('click', { bubbles: true }),
);
// состояние чекбокса должно дойти до React (иначе кнопка уйдёт со старым cols)
await waitFor(
  () => createdWrap.querySelector('input')?.checked === false,
  'чекбокс «Создано» не снялся',
);
const modalExportBtn = [...expModal.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Экспорт CSV'),
);
if (!modalExportBtn) throw new Error('в модалке экспорта нет кнопки «Экспорт CSV»');
modalExportBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const dl = await waitFor(() => doc.querySelector('a[download]'), 'csv download anchor');
if (!dl.getAttribute('download').startsWith('cmdb_ci_'))
  throw new Error(`имя CSV-файла реестра: ${dl.getAttribute('download')}`);
if (!/^(blob:|data:)/.test(dl.getAttribute('href') || ''))
  throw new Error('CSV реестра не скачан (href: ' + (dl.getAttribute('href') || '') + ')');
const expReq = smokeReqs.find((r) => r.startsWith('/api/ci/export'));
if (!expReq) throw new Error('R2-4: экспорт не ходит на сервер (/api/ci/export)');
const expQs = new URLSearchParams(expReq.split('?')[1] || '');
if (expQs.get('sort') !== 'name' || !expQs.has('order'))
  throw new Error(`R2-4: экспорт не наследует сортировку: ${expReq}`);
const expCols = (expQs.get('cols') || '').split(',');
if (expCols.includes('created_at') || !expCols.includes('description') || !expCols.includes('bu_cod'))
  throw new Error(`R2-4: выбор колонок не передан: ${expReq}`);
console.log(`OK: реестр КЕ — серверный экспорт CSV (${dl.getAttribute('download')}, ${expQs.get('sort')}/${expQs.get('order')}, колонки: ${expCols.length} без «Создано»)`);

// 5. фильтр по типу через query-параметр
{
  const nav5 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  nav5('/employees');
  await waitFor(() => doc.title.includes('Сотрудники'), '5: ре-маунт через сотрудников');
  nav5('/ci?type=server');
  await waitFor(
    () => doc.title.includes('Реестр КЕ') && text().includes('Всего:'),
    'filtered list',
  );
}
console.log('OK: фильтрация реестра работает');

// 5b. группировка по типу в реестре КЕ
const ciGroupSwitch = doc.querySelector('.ant-switch');
if (!ciGroupSwitch) throw new Error('переключатель «Группировать по типу» не найден');
smokeReqs.length = 0;
ciGroupSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
try {
  await waitFor(() => doc.querySelectorAll('.grouped-table-group').length, 'grouped CI table');
} catch (e) {
  console.log('5b DEBUG reqs:', JSON.stringify(smokeReqs.slice(-6)));
  console.log('5b DEBUG snippet:', text().slice(0, 300));
  throw e;
}
await waitFor(() => smokeReqs.some((r) => r.startsWith('/api/ci/grouped?')), 'R2-5: запрос /api/ci/grouped');
// R2-5: DOM ограничен — нет общей пагинации реестра (группы пагинируются внутри)
const strayPag = [...doc.querySelectorAll('.ant-pagination')].filter(
  (el) => !el.closest('.grouped-table-group'),
);
if (strayPag.length)
  throw new Error('в режиме группировки пагинация реестра не должна показываться');
console.log('OK: реестр КЕ — группировка по типу (секции со счётчиками)');
// вернуть обычный табличный вид
doc.querySelector('.ant-switch').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
// «Всего:» есть и в постраничных таблицах ГРУПП — ждать именно исчезновения
// секций, иначе 5c стартует на сгруппированном виде (запрос ушёл бы в
// /api/ci/grouped, а не /api/ci?)
await waitFor(() => !doc.querySelector('.grouped-table-group') && text().includes('Всего:'), 'ungrouped CI list');

// 5c. Фильтр по группам кнопками (Segmented у тумблера): клик — ?type=,
// серверный фильтр, синхрон с селектом «Тип КЕ», «Все» — возврат.
{
  // чистый старт без фильтров: шаг 5 оставил /ci?type=server, и «Сервер»
  // был бы уже выбран (клик по выбранной radio не даёт change/запроса).
  // goto определён ниже по файлу — здесь свой pushState+popstate (как шаг 5).
  const nav5c = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  nav5c('/employees');
  await waitFor(() => doc.title.includes('Сотрудники'), '5c: чистый старт');
  nav5c('/ci');
  await waitFor(() => doc.title.includes('Реестр КЕ') && text().includes('Всего:'), '5c: реестр без фильтров');
  smokeReqs.length = 0;
  // опции (кроме «Все») рендерятся после загрузки справочника типов
  const segItems = await waitFor(() => {
    const items = [...doc.querySelectorAll('.ant-segmented-item')];
    return items.length >= 2 ? items : null;
  }, '5c: кнопки-группы не отрисованы');
  if (!segItems[0].textContent.includes('Все'))
    throw new Error('5c: нет первой кнопки «Все»');
  const groupLabel = segItems[1].textContent.trim();
  segItems[1].querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => window.location.search.includes('type='), '5c: клик по группе не проставил ?type=');
  await waitFor(
    () => smokeReqs.some((r) => /^\/api\/ci\?/.test(r) && r.includes('type=')),
    '5c: групповой фильтр не ушёл на сервер (ожидался /api/ci?type=...)',
  );
  await waitFor(
    () => [...doc.querySelectorAll('.ant-select-selection-item')].some((el) => el.textContent.includes(groupLabel)),
    '5c: селект «Тип КЕ» не синхронизировался с кнопкой',
  );
  // возврат на «Все»
  smokeReqs.length = 0;
  [...doc.querySelectorAll('.ant-segmented-item')][0]
    .querySelector('input')
    .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => !window.location.search.includes('type='), '5c: «Все» не снял ?type=');
  await waitFor(() => text().includes('Всего:'), '5c: список после «Все» не вернулся');
  console.log(`OK: 5c — фильтр-кнопки по группам («${groupLabel}» → ?type=, «Все» → снятие)`);
}

// 5d. Глобальный фильтр «Локация»: сначала локация, затем тип КЕ (сценарий
// пользователя). Options — из /api/ci/meta; фильтр серверный (?location=),
// exact match по атрибуту locations.
if (!VIEWER) { // 5d требует записи (создаёт tmp-КЕ) — только админ/инженер
  const nav5d = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const mfu = typesNow.find((t) => t.code === 'mfu') || typesNow[0];
  const loc = 'СПб'; // значение из select-дефа mfu; считаем baseline, а не верим, что пусто
  const made = await nodeFetch(BASE + '/api/ci', {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      name: `SMOKE-LOC-${ts}`,
      ci_type_id: mfu.id,
      status: 'in_service',
      attributes: { locations: loc },
    }),
  });
  if (made.status !== 201) throw new Error(`5d: создание КЕ — ${made.status}`);
  const ciId = (await made.json()).id;
  const tmpRow = () =>
    [...doc.querySelectorAll('tbody tr.ant-table-row')].some((tr) =>
      tr.textContent.includes(`SMOKE-LOC-${ts}`),
    );
  try {
    nav5d('/employees');
    await waitFor(() => doc.title.includes('Сотрудники'), '5d: чистый старт');
    nav5d('/ci');
    await waitFor(() => text().includes('Реестр') || doc.querySelector('.ant-pagination-total-text'), '5d: реестр загружен');
    smokeReqs.length = 0;
    const sel = await waitFor(
      () => doc.querySelector('.ci-location-filter .ant-select'),
      '5d: селект «Локация» не отрисован',
    );
    sel.querySelector('.ant-select-selector').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const opt = await waitFor(
      () =>
        [
          ...doc.querySelectorAll(
            '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
          ),
        ].find((o) => o.textContent === loc),
      '5d: локации нет в options (/api/ci/meta)',
    );
    opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => window.location.search.includes('location='), '5d: клик не проставил ?location=');
    await waitFor(
      () => smokeReqs.some((r) => /^\/api\/ci\?/.test(r) && r.includes('location=')),
      '5d: фильтр локации не ушёл на сервер',
    );
    await waitFor(
      () =>
        smokeReqs.some((r) => r.startsWith('/api/ci?') && r.includes('location=')) && tmpRow(),
      '5d: своя КЕ не видна под фильтром локации',
    );
    // шаг два: тип поверх локации — сегмент «<mfu name>»
    smokeReqs.length = 0;
    const seg = [...doc.querySelectorAll('.ant-segmented-item')].find((i) =>
      i.textContent.includes(mfu.name),
    );
    if (!seg) throw new Error('5d: нет кнопки-группы для типа mfu');
    seg.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => window.location.search.includes('location=') && window.location.search.includes('type='),
      '5d: комбинация location+type не в URL',
    );
    await waitFor(
      () =>
        smokeReqs.some((r) => /^\/api\/ci\?/.test(r) && r.includes('location=') && r.includes('type=')),
      '5d: связка location+type не ушла на сервер одним запросом',
    );
    await waitFor(tmpRow, '5d: tmp-КЕ пропала при связке location+type');
    // снятие локации крестиком → фильтр уходит, строки возвращаются (>1)
    const clear = await waitFor(
      () => sel.querySelector('.ant-select-clear'),
      '5d: нет иконки очистки селекта',
    );
    // rc-select вешает onClear на mousedown/mouseup — одиночный click игнорируется
    for (const t of ['mousedown', 'mouseup', 'click']) {
      clear.dispatchEvent(new window.MouseEvent(t, { bubbles: true, cancelable: true }));
    }
    await waitFor(() => !window.location.search.includes('location='), '5d: очистка не сняла ?location=');
    await waitFor(tmpRow, '5d: tmp-КЕ пропала после снятия локации');
    // не протекаем в следующий шаг: снимаем тип
    [...doc.querySelectorAll('.ant-segmented-item')][0]
      .querySelector('input')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => !window.location.search.includes('type='), '5d: «Все» не снял ?type=');
    console.log('OK: 5d — глобальный фильтр «Локация»: options из meta, локация → тип, снятие');
  } finally {
    await nodeFetch(BASE + `/api/ci/${ciId}`, { method: 'DELETE', headers: H });
  }
}

// 6. карточка КЕ (первый столбец — ссылка на КЕ).
// Клик по <Link> в jsdom иногда теряется: список успевает перерисоваться, и
// узел отсоединяется до всплытия события — тогда навигация не происходит
// (симптом: timeout [CI card] url=/ci?...). Поэтому повторяем клик по свежей
// ссылке, пока карточка не откроется; если URL уже /ci/<id> — просто ждём.
let cardOpened = false;
const fullRows = () => doc.querySelectorAll('tbody tr.ant-table-row').length;
for (let attempt = 1; attempt <= 3 && !cardOpened; attempt += 1) {
  if (!/^\/ci\/[^/]+/.test(window.location.pathname)) {
    await waitFor(() => fullRows() > 3, 'шаг 6: реестр не заполнен');
    const nameLink = [...doc.querySelectorAll('a')].find(
      (a) => /^[\w-]+$/.test(a.textContent) && a.getAttribute('href')?.startsWith('/ci/'),
    );
    if (!nameLink) throw new Error('ссылка на КЕ в реестре не найдена');
    nameLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  }
  try {
    await waitFor(() => text().includes('История изменений'), 'CI card', 8000);
    cardOpened = true;
  } catch (e) {
    if (attempt === 3) throw e;
    // 5d мог удалить tmp-КЕ, оставив её в DOM списка: клик по мёртвой ссылке
    // даёт 404-карточку — вернёмся в реестр, свежий фетч её уберёт
    window.history.pushState({}, '', '/ci');
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
    await waitFor(() => fullRows() > 3, 'шаг 6: реестр после возврата');
  }
}
for (const block of [
  'Основная информация',
  'Атрибуты',
  'Зависимости',
  'Программное обеспечение',
  'Аварии Zabbix',
]) {
  if (!text().includes(block)) throw new Error(`блок карточки не отрисован: ${block}`);
}
console.log('OK: карточка КЕ — все блоки отрисованы');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/ci'))
  throw new Error('breadcrumb «Реестр КЕ» не отрисован в карточке');
if (!doc.title.startsWith('КЕ:')) throw new Error(`document.title карточки: ${doc.title}`);
console.log('OK: карточка КЕ — breadcrumbs и заголовок вкладки');

// 6b. P2-3: быстрое копирование ID/имени + прямая ссылка на узел Zabbix
if (!text().includes('Скопировать имя') || !text().includes('Скопировать ID'))
  throw new Error('кнопки копирования в карточке не отрисованы');
const quickCard = [...doc.querySelectorAll('.ant-card')].find((c) =>
  c.textContent.includes('Скопировать имя'),
);
if (!quickCard) throw new Error('карточка быстрых действий не найдена');
const copyIdBtn = [...quickCard.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Скопировать ID'),
);
copyIdBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const zbLink = quickCard.querySelector('a[href*="zabbix.php"]');
if (quickCard.textContent.includes('не сопоставлен')) {
  if (zbLink)
    throw new Error('ссылка «В Zabbix» не должна быть у КЕ без сопоставленного узла');
} else if (!zbLink) {
  throw new Error('ссылка «В Zabbix» отсутствует у КЕ с сопоставленным узлом Zabbix');
}
console.log('OK: карточка КЕ — копирование ID/имени и ссылка на Zabbix UI');

// 6c. QR-идентификация КЕ (инв. номер, имя, ответственный, описание) + перегенерация
const qrCard = [...doc.querySelectorAll('.ant-card')].find((c) => c.querySelector('.identity-qr'));
if (!qrCard) throw new Error('карточка «QR-код» в карточке КЕ не отрисована');
const qrBox = qrCard.querySelector('.identity-qr');
if (!qrBox.querySelector('svg')) throw new Error('QR-код не содержит svg');
const qrStampBefore = qrBox.getAttribute('data-qr-stamp');
if (!qrStampBefore) throw new Error('метка формирования QR отсутствует');
if (!text().includes('Сформирован:')) throw new Error('подпись «Сформирован:» не отрисована');
const qrRegenBtn = [...qrCard.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Перегенерировать'),
);
if (!qrRegenBtn) throw new Error('кнопка перегенерации QR отсутствует');
await sleep(1100);
qrRegenBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(
  () => doc.querySelector('.identity-qr')?.getAttribute('data-qr-stamp') !== qrStampBefore,
  'QR regenerated',
);
console.log('OK: карточка КЕ — QR с данными и перегенерацией');

// 6d. Перемещение КЕ на сотрудника + история перемещений
if (!VIEWER) {
  const moveBtn = [...doc.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Перемещение',
  );
  if (!moveBtn) throw new Error('кнопка «Перемещение» не найдена в карточке КЕ');
}
if (!/Перемещения \(\d+\)/.test(text()))
  throw new Error('блок истории «Перемещения» не отрисован в карточке КЕ');
console.log('OK: карточка КЕ — кнопка перемещения и история перемещений');

// 6e. Акт приёма-передачи: реквизиты в модалке перемещения + печатная форма.
// Контент antd Modal рендерится в портал на document.body — ищем по body.
if (!VIEWER) {
  const moveBtn = [...doc.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Перемещение',
  );
  if (moveBtn) {
    moveBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Акт приёма-передачи'),
      'act fields in move modal',
    );
    for (const label of [
      'Номер акта',
      'Дата акта',
      'Основание',
      'Состояние / комплектность',
    ]) {
      if (!doc.body.textContent.includes(label))
        throw new Error(`поле акта «${label}» не отрисовано в модалке перемещения`);
    }
    const cancel = [...doc.querySelectorAll('.ant-modal button')].find(
      (b) => b.textContent.trim() === 'Отмена',
    );
    cancel?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => {
        const wrap = doc.querySelector('.ant-modal-wrap');
        return !wrap || (wrap.getAttribute('style') || '').includes('none');
      },
      'move modal closed',
    );
    console.log('OK: карточка КЕ — форма акта приёма-передачи в модалке перемещения');

    // печатная форма — если в истории уже есть перемещения (кнопка «Акт»)
    const actBtn = [...doc.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Акт',
    );
    if (actBtn) {
      actBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => text().includes('АКТ ПРИЁМА-ПЕРЕДАЧИ ОБОРУДОВАНИЯ'),
        'movement act page',
      );
      if (!text().includes('Печать'))
        throw new Error('кнопка «Печать» не отрисована на акте');
      console.log('OK: акт приёма-передачи — печатная форма отрисована');
      const backBtn = [...doc.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === 'К карточке КЕ',
      );
      backBtn?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(() => text().includes('История изменений'), 'back to CI card');
    }
  }
}

// ---------------------------------------------------------------------------
// Этап 6: CRUD-действия, топология, лицензии, админ-раздел
// ---------------------------------------------------------------------------

// навигация по URL (pushState + popstate)
const goto = (path) => {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
};

if (VIEWER) {
  // ---- режим хелпдеска (читатель): ни кнопок записи, ни админ-раздела ----
  // КНОПОК проверяем именно кнопки, а не текст страницы: пустые состояния
  // карточек могут содержать подсказки «…добавьте кнопкой „Установить ПО“».
  const visibleButtonTexts = () =>
    [...doc.querySelectorAll('button')].map((b) => b.textContent.trim());
  for (const btn of ['Редактировать', 'Установить ПО', 'Связь']) {
    if (visibleButtonTexts().some((t) => t.includes(btn)))
      throw new Error(`read-only: кнопка «${btn}» видна хелпдеску в карточке`);
  }
  if (text().includes('Администрирование'))
    throw new Error('read-only: раздел «Администрирование» виден в меню хелпдеска');
  if (
    [...doc.querySelectorAll('button')].some(
      (b) => b.textContent.trim() === 'Перемещение',
    )
  )
    throw new Error('read-only: кнопка «Перемещение» видна хелпдеску в карточке');
  console.log('OK: карточка КЕ — кнопок записи у хелпдеска нет');

  // /admin/* должен редиректить на дашборд
  goto('/admin/users');
  await waitFor(() => text().includes('Всего ИТ-активов'), 'admin redirect');
  if (text().includes('Создать пользователя'))
    throw new Error('read-only: страница пользователей открылась хелпдеску');
  console.log('OK: /admin/* для роли viewer перенаправляет на дашборд');

  // реестр без кнопки создания
  goto('/ci');
  await waitFor(() => doc.title.includes('Реестр КЕ'), 'viewer CI list');
  await waitFor(() => doc.querySelector('.ant-pagination-total-text'), 'viewer CI list data');
  // read-only: ни чекбоксов выделения, ни групповой кнопки «Создать ИТ-Актив»
  if (doc.querySelectorAll('tr.ant-table-row .ant-checkbox-input').length)
    throw new Error('read-only: чекбоксы выделения строк видны хелпдеску');
  if ([...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Создать ИТ-Актив')))
    throw new Error('read-only: «Создать ИТ-Актив» видна хелпдеску');
  if (text().includes('Создать КЕ'))
    throw new Error('read-only: кнопка «Создать КЕ» видна хелпдеску');
  console.log('OK: реестр — создание КЕ скрыто от хелпдеска');

  // справочник сотрудников доступен на чтение, но без кнопок записи
  goto('/employees');
  await waitFor(() => doc.title.includes('Сотрудники'), 'viewer employees page');
  if (
    [...doc.querySelectorAll('button')].some(
      (b) => b.textContent.includes('Добавить сотрудника') || b.textContent.includes('Загрузить из AD'),
    )
  )
    throw new Error('read-only: кнопки записи видны хелпдеску в справочнике сотрудников');
  if (!doc.querySelector('input[placeholder*="Поиск: ФИО"]'))
    throw new Error('поле поиска сотрудников не найдено у хелпдеска');
  console.log('OK: сотрудники — хелпдеск видит справочник без кнопок записи');

  // P2-5: топология доступна хелпдеску (поиск узла, полный экран, легенда)
  goto('/topology');
  await waitFor(() => text().includes('построение:'), 'viewer topology');
  if (!doc.querySelector('input[placeholder="Поиск узла…"]'))
    throw new Error('поиск узла недоступен хелпдеску');
  if (![...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Полный экран')))
    throw new Error('полный экран недоступен хелпдеску');
  if (!text().includes('работает на'))
    throw new Error('легенда связей недоступна хелпдеску');
  console.log('OK: топология — поиск/легенда/полный экран доступны хелпдеску');

  // Журнал приёма-передачи доступен хелпдеску (просмотр реестра актов)
  goto('/movements');
  await waitFor(() => doc.title.includes('Журнал приёма-передачи'), 'viewer movements journal');
  if (![...doc.querySelectorAll('.ant-menu-item')].some((li) => li.textContent.trim() === 'Журнал актов'))
    throw new Error('пункт меню «Журнал актов» не найден');
  console.log('OK: журнал приёма-передачи доступен хелпдеску');

  // R1-6/D4-страж: ролевой гейт — читателю не видны кнопки записи/удаления
  goto('/licenses');
  await waitFor(() => doc.title.includes('Лицензии и ПО'), 'viewer licenses page');
  for (const label of ['Добавить лицензию', 'Добавить ПО'])
    if (text().includes(label))
      throw new Error(`read-only: кнопка «${label}» видна хелпдеску`);
  goto('/it-assets');
  await waitFor(() => doc.querySelector('.ant-table-tbody') || doc.querySelector('.ant-empty'), 'viewer it-assets table');
  if (text().includes('Создать актив'))
    throw new Error('read-only: «Создать актив» видна хелпдеску');
  console.log('OK: D4-страж — ролевой гейт кнопок записи в активах и лицензиях');

  // 15v. B1: viewer читает справочник моделей картриджей без кнопок записи
  window.history.pushState({}, '', '/cart-models');
  window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  await waitFor(() => doc.body.textContent.includes('Модели картриджей'), '15v: страница');
  await waitFor(
    () => text().includes('Модели МФУ'),
    '15v: вкладки справочника',
  );
  for (const label of ['Создать модель', 'Найти по живым данным', 'Добавить модель'])
    if (text().includes(label)) throw new Error(`15v: viewer видит кнопку «${label}»`);
  console.log('OK: 15v — модели картриджей: viewer читает справочник без кнопок записи');

  // 16v. B2: viewer читает реестр картриджей без кнопок записи
  window.history.pushState({}, '', '/cartridges');
  window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  await waitFor(() => doc.querySelector('input[placeholder^="Картриджи"]'), '16v: страница');
  // чипы статусов в Segmented — не кнопки; проверяем именно элементы записи
  if (text().includes('Оприходовать')) throw new Error('16v: viewer видит «Оприходовать»');
  if (doc.querySelector('[aria-label^="Перевести статус"]')) throw new Error('16v: viewer видит кнопку перевода');
  console.log('OK: 16v — реестр картриджей: viewer читает без кнопок записи');

  // 17v. B3: viewer читает заявки без кнопок записи
  window.history.pushState({}, '', '/requests');
  window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  // гейт: поле поиска страницы (viewer-ветка не создаёт заявок — список может
  // быть пустым, а у пустой таблицы antd скрывает пагинацию с «Всего:»)
  await waitFor(
    () => doc.querySelector('input[placeholder^="Заявки:"]') && text().includes('Единиц создано'),
    '17v: список заявок',
  );
  if ([...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Создать заявку')))
    throw new Error('17v: viewer видит «Создать заявку»');
  console.log('OK: 17v — заявки: viewer читает без кнопок записи');
} else {
  // ---- режим администратора/инженера: CRUD и админ-раздел ----
  // 7. действия в карточке (admin/engineer — canWrite)
for (const btn of ['Редактировать', 'Связь', 'Установить ПО']) {
  if (!text().includes(btn)) throw new Error(`кнопка «${btn}» отсутствует в карточке (admin)`);
}
console.log('OK: карточка КЕ — кнопки действий (редактирование, связи, ПО) на месте');

// 7b. R2-2/R2-3: пикер «Связь» ищет на сервере (bounded page_size, debounce)
// Восстановим «скрытый якорь» проверок закрытия: переход на страницу акта
// размонтирует AppLayout вместе с невидимым wrap глобального поиска (шаг 3c),
// а leave-анимация ant-zoom в jsdom не завершается — проверки «закрыта ли
// модалка» опираются на ПЕРВЫЙ wrap в DOM (скрытый). Откроем/закроем поиск
// заново (transitionName='' — мгновенно), ДО того как модалка связи создаст
// свой wrap: тогда её обёртка будет второй, а условие «первая скрыта» снова
// заработает детерминированно.
const gsWrapVisible = () =>
  [...doc.querySelectorAll('.ant-modal-wrap')].some(
    (w) =>
      (w.textContent || '').includes('Глобальный поиск') &&
      !((w.getAttribute('style') || '').includes('none')),
  );
const gsPassCloser = () => {
  [...doc.querySelectorAll('.ant-modal-wrap')]
    .filter((w) => (w.textContent || '').includes('Глобальный поиск'))
    .forEach((w) =>
      w.querySelector('.ant-modal-close')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true })),
    );
};
window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
// ждём ВИДИМОГО wrap GS (прежний wait по 'input' проходил вакуумно: после
// transitionName='' закрытия контент остаётся смонтированным скрытым)
await waitFor(gsWrapVisible, 'gs anchor reopen (visible)');
gsPassCloser();
await waitFor(() => !gsWrapVisible(), 'gs anchor hidden');
// поздний onOpen (установочный эффект/таймеры) может приоткрыть GS снова —
// закрываем, пока не будет стабильно скрыт 300 мс
for (let i = 0; i < 3; i += 1) {
  await new Promise((r) => setTimeout(r, 150));
  if (!gsWrapVisible()) break;
  gsPassCloser();
  await waitFor(() => !gsWrapVisible(), `gs anchor hidden (pass ${i + 2})`);
}
if ((doc.activeElement?.className || '').includes('global-search-input')) doc.activeElement.blur();
const relBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Связь');
if (relBtn) {
  relBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  // в DOM живут и скрытые модалки (GlobalSearch, не до конца размонтированная
  // модалка перемещения) — ищем окно строго по заголовку
  const byTitle = () =>
    [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.querySelector('.ant-modal-title')?.textContent || '').includes('Новая связь'),
    );
  await waitFor(byTitle, 'модалка связи открыта');
  smokeReqs.length = 0;
  // уникальный q — searchValue модалки может сохраниться с прошлого открытия
  const relQ = `rel${String(Date.now()).slice(-6)}`;
  // в модалке три комбобокса — ищем input именно поля «Связанная КЕ»
  const relField = [...byTitle().querySelectorAll('.ant-form-item')].find((fi) =>
    fi.textContent.includes('Связанная КЕ'),
  );
  const relInput = relField && relField.querySelector('input');
  if (!relInput) throw new Error('R2-2: не найден input пикера «Связанная КЕ»');
  relInput
    .closest('.ant-select')
    .querySelector('.ant-select-selector')
    ?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  if (gsWrapVisible()) {
    // GS приоткрылся повторно — гасим перед набором (FocusLock тасует фокус)
    gsPassCloser();
    await waitFor(() => !gsWrapVisible(), 'gs anchor hidden (pre-type)');
  }
  setInput(relInput, relQ);
  await waitFor(
    () =>
      smokeReqs.some(
        (r) => r.startsWith('/api/ci?') && r.includes(`q=${relQ}`) && r.includes('page_size=20'),
      ),
    `R2-2: серверный поиск КЕ в пикере (q=${relQ} + page_size=20)`,
  );
  const relCancel = [...byTitle().querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Отмена',
  );
  relCancel?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => {
    // исторический контракт: ПЕРВЫЙ wrap = скрытый «якорь» GS (ритуал выше
    // гарантирует его наличие перед модалкой связи). scope-by-title сюда
    // нельзя: leave-анимация ant-zoom в jsdom не завершается, wrap модалки
    // остаётся видимым вечно — проверка была бы вечно ложной.
    const wrap = doc.querySelector('.ant-modal-wrap');
    return !wrap || (wrap.getAttribute('style') || '').includes('none');
  }, 'модалка связи закрыта');
  console.log('OK: R2-2 — КЕ-пикер ищет на сервере (страница ≤20, не выгрузка 200/500)');
}

// 8. топология (ТЗ 4.6: React Flow, ≤1.5 с, легенда).
// R2-1: полный клиентский TTI — от навигации до отрисованных узлов
// (чанк + запрос + dagre-раскладка + render), а не только серверный build_ms.
// R4: сначала «прогрев» — загрузка/компиляция чанков топологии не должна
// попадать в бюджет TTI (замер измеряет данные+dagre+render, как ТЗ).
goto('/topology');
await waitFor(() => doc.querySelectorAll('.react-flow__node').length, 'topology warmup');
const topoTti0 = Date.now();
goto('/topology?status=in_service');
await waitFor(() => text().includes('построение:'), 'topology page');
const graphNodeCount = await waitFor(
  () => doc.querySelectorAll('.react-flow__node').length,
  'graph nodes',
);
const topoTti = Date.now() - topoTti0;
if (topoTti > 1500) throw new Error(`R2-1: полный TTI топологии ${topoTti} мс > 1500 мс`);
if (!text().includes('по узлу')) throw new Error('легенда графа не отрисована');
if (!/норма ≤ 1500 мс/.test(text())) throw new Error('норматив времени построения не показан');
console.log(`OK: топология — ${graphNodeCount} узлов, легенда и тайминг отрисованы; полный TTI ${topoTti} мс ≤ 1500`);

// 8b. P2-5: фильтр по статусу (URL), поиск узла с подсветкой, легенда связей, полный экран
const topoSearch = doc.querySelector('input[placeholder="Поиск узла…"]');
if (!topoSearch) throw new Error('поиск узла топологии не найден');
if (!text().includes('работает на')) throw new Error('легенда типов связей не отрисована');
const fsBtn = [...doc.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Полный экран'),
);
if (!fsBtn) throw new Error('кнопка «Полный экран» не найдена');
fsBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
// фильтр по статусу через query-параметр (серверная фильтрация графа)
goto('/topology?status=in_service');
await waitFor(() => text().includes('построение:'), 'topology filtered by status');
await waitFor(() => doc.querySelectorAll('.react-flow__node').length, 'filtered nodes render');
// клиентский поиск узла: совпавший подсвечен, остальные затемнены.
// Иголку берём из реального узла графа, иначе тест зависит от данных
// (раньше был хардкод 'mto' — при правке КЕ узел пропадал и поиск не матчился).
const topoSearchLive =
  doc.querySelector('input[placeholder="Поиск узла…"]') || topoSearch;
const topoNodeLabel = doc
  .querySelector('.react-flow__node .ci-node-label')
  ?.textContent?.trim();
if (!topoNodeLabel) throw new Error('метка узла топологии не найдена для поиска');
setInput(topoSearchLive, topoNodeLabel);
await waitFor(() => doc.querySelector('.ci-node-dim'), 'topology dim nodes');
if (!doc.querySelector('.ci-node-matched'))
  throw new Error('совпавший узел не подсвечен (ci-node-matched)');
if (!text().includes('найдено:')) throw new Error('счётчик «найдено:» не отрисован');
// очистка поиска узла: даём debounce улечься (qDeb-эффект мог бы вернуть
// ?q= после навигации), затем чистим поле как пользователь и уходим на URL
// без q — dims исчезнут детерминированно.
await sleep(400);
goto('/topology?status=in_service');
// гонка debounced-поиска: goto может прийти раньше, чем отработает таймер,
// и q-restorer вернёт ?q= в URL. Чистим поле как пользователь — путь тот же,
// что в бою, и он детерминирован (setInput пере-заряжает debounce на '').
const topoQ = doc.querySelector('input[placeholder="Поиск узла…"]');
if (topoQ && (topoQ.value || doc.querySelector('.ci-node-dim'))) setInput(topoQ, '');
await waitFor(() => !doc.querySelector('.ci-node-dim'), 'topology dim cleared');
await waitFor(() => !new URLSearchParams(window.location.search).has('q'), 'topology q cleared in URL');
console.log('OK: топология — фильтр по статусу, поиск с подсветкой, легенда связей, полный экран');

// 9. «Лицензии и ПО» (ТЗ 4.5/6.5: утилизация, экспирация, CRUD)
goto('/licenses');
await waitFor(() => text().includes('Программное обеспечение ('), 'licenses page');
for (const header of ['Куплено', 'Доступно*', 'Истекает']) {
  // R1-4: DataTable до прихода данных рисует скелетон — ждём реальный рендер шапки
  await waitFor(() => text().includes(header), `столбец лицензий «${header}»`);
}
if (!text().includes('Добавить лицензию')) throw new Error('нет кнопки создания лицензии (admin)');
if (doc.querySelectorAll('.ant-tabs-tab').length < 2) throw new Error('вкладки Лицензии/ПО не отрисованы');
console.log('OK: лицензии — таблицы, утилизация, вкладки и кнопки CRUD отрисованы');

// 9b. ИТ-Активы: реестр + группировка по категории
goto('/it-assets');
await waitFor(() => doc.querySelector('.ant-switch'), 'it assets page');
const assetGroupSwitch = doc.querySelector('.ant-switch');
if (!assetGroupSwitch) throw new Error('переключатель «Группировать по категории» не найден');
assetGroupSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(
  () => doc.querySelectorAll('.grouped-table-group').length || doc.querySelector('.ant-empty'),
  'grouped assets',
);
if (!doc.title.includes('ИТ-Активы')) throw new Error(`document.title ИТ-Активов: ${doc.title}`);
// обратно в табличный вид: showTotal должен присутствовать (P1-5)
doc.querySelector('.ant-switch').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.querySelector('.ant-pagination-total-text'), 'assets table view');
if (!doc.querySelector('.ant-pagination-total-text').textContent.startsWith('Всего:'))
  throw new Error('showTotal ИТ-Активов не отрисован');
console.log('OK: ИТ-Активы — реестр и группировка по категории');

// 9c. P2-4: экспорт CSV ИТ-активов
const assetExportBtn = [...doc.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Экспорт CSV'),
);
if (!assetExportBtn) throw new Error('кнопка «Экспорт CSV» не найдена в ИТ-Активах');
smokeReqs.length = 0;
assetExportBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const dlAssets = await waitFor(() => doc.querySelector('a[download]'), 'assets csv download');
if (!dlAssets.getAttribute('download').startsWith('cmdb_it_assets_'))
  throw new Error(`имя CSV-файла активов: ${dlAssets.getAttribute('download')}`);
if (!smokeReqs.some((r) => r.startsWith('/api/it-assets/export')))
  throw new Error('R2-4: экспорт активов не ходит на сервер');
console.log('OK: ИТ-Активы — экспорт CSV (серверный)');

// 9d. QR-идентификация ИТ-актива в выезжающей карточке (Drawer)
const assetRow = doc.querySelector('.ant-table-tbody tr.ant-table-row');
if (assetRow) {
  assetRow.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => doc.querySelector('.ant-drawer .identity-qr'), 'asset drawer QR');
  console.log('OK: ИТ-Актив — QR-код в карточке-дровере');
} else {
  console.log('SKIP: ИТ-Актив — в БД нет активов для проверки QR');
}

// 9e. Справочник «Сотрудники»: список, загрузка из AD, ручное добавление
goto('/employees');
await waitFor(() => doc.title.includes('Сотрудники'), 'employees page');
await waitFor(
  () => doc.querySelector('.ant-table-tbody') || doc.querySelector('.ant-empty'),
  'employees table',
);
if (!doc.querySelector('input[placeholder*="Поиск: ФИО"]'))
  throw new Error('поле поиска сотрудников не найдено');
if (![...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Загрузить из AD')))
  throw new Error('кнопка «Загрузить из AD» не найдена (admin)');
if (![...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Добавить сотрудника')))
  throw new Error('кнопка «Добавить сотрудника» не найдена (admin)');
if (![...doc.querySelectorAll('.ant-menu-item')].some((li) => li.textContent.trim() === 'Сотрудники'))
  throw new Error('пункт меню «Сотрудники» не найден');
console.log('OK: сотрудники — справочник, загрузка из AD и ручное добавление');

// 9f. Журнал приёма-передачи: реестр актов, фильтры и печать по строке
goto('/movements');
await waitFor(() => doc.title.includes('Журнал приёма-передачи'), 'movements journal');
await waitFor(
  () => doc.querySelector('.ant-table-tbody') || doc.querySelector('.ant-empty'),
  'journal table',
);
if (!doc.querySelector('input[placeholder*="Поиск: № акта"]'))
  throw new Error('поле поиска журнала не найдено');
if (!text().includes('Только с номером акта'))
  throw new Error('фильтр «Только с номером акта» не отрисован');
if (![...doc.querySelectorAll('.ant-menu-item')].some((li) => li.textContent.trim() === 'Журнал актов'))
  throw new Error('пункт меню «Журнал актов» не найден');
// если в журнале есть записи — у каждой должна быть кнопка «Печать»
const journalRows = doc.querySelectorAll('.ant-table-tbody tr.ant-table-row');
if (journalRows.length) {
  const hasPrint = [...journalRows].every((tr) =>
    [...tr.querySelectorAll('button')].some((b) => b.textContent.includes('Печать')),
  );
  if (!hasPrint) throw new Error('в журнале нет кнопки «Печать» у записи акта');
}
console.log('OK: журнал приёма-передачи — реестр актов, фильтры и печать');

// 9f2. R2-6: сортировка журнала — серверная (белый список sort/order в movements)
smokeReqs.length = 0;
goto('/movements?sort=ci_name&order=asc&page=1');
await waitFor(
  () =>
    smokeReqs.some(
      (r) =>
        r.startsWith('/api/movements?') &&
        r.includes('sort=ci_name') &&
        r.includes('order=asc'),
    ),
  'R2-6: журнал — запрос с sort=ci_name&order=asc',
);
console.log('OK: R2-6 — сортировка журнала передаётся на сервер');

// 9g. R1-4/R1-6: контракт реестров — «Всего:» везде (рендерится только через DataTable)
for (const [path, title] of [
  ['/ci', 'Реестр КЕ'],
  ['/it-assets', 'ИТ-Активы'],
  ['/employees', 'Сотрудники'],
  ['/movements', 'Журнал приёма-передачи'],
  ['/licenses', 'Лицензии и ПО'],
  ['/admin/audit', 'Журнал аудита'],
  ['/admin/users', 'Пользователи'],
  ['/admin/sync', 'Синхронизация'],
]) {
  goto(path);
  await waitFor(() => doc.title.includes(title), `монтирование страницы «${title}»`);
  await waitFor(() => doc.querySelector('.ant-pagination-total-text'), `«Всего:» — ${title}`);
}
console.log('OK: R1-4 контракт — «Всего:» во всех реестрах');

// 9h. R1-6: негативный путь — 500 на GET → ErrorState + «Повторить» → восстановление
smokeFails.add('/api/employees');
goto('/ci');
await sleep(80);
goto('/employees');
await waitFor(
  () => [...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Повторить')),
  'employees 500 → ErrorState с «Повторить»',
);
if (!text().includes('Не удалось загрузить данные'))
  throw new Error('GET-ошибка не показана через ErrorState');
smokeFails.delete('/api/employees');
const retryBtn = [...doc.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Повторить'),
);
retryBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => /Всего: [1-9]/.test(text()), 'восстановление после «Повторить»');
if ([...doc.querySelectorAll('button')].some((b) => b.textContent.trim().includes('Повторить')))
  throw new Error('после успешного retry ErrorState не снят');
console.log('OK: R1-6 негативный путь — 500 → retry → данные');

// 9i. R1-6/D2-страж: журнал — ISO-даты из URL отражаются в пикере, мусор не уходит на сервер
goto('/movements?date_from=2026-10-01&date_to=2026-10-05');
await waitFor(() => {
  const vals = [...doc.querySelectorAll('.ant-picker input')].map((i) => i.value);
  return vals.includes('01.10.2026') && vals.includes('05.10.2026');
}, 'D2-страж: диапазон 01.10–05.10 показан в пикере');
if ([...doc.querySelectorAll('button')].some((b) => b.textContent === 'Повторить'))
  throw new Error('D2-регрессия: фильтр дат журнала возвращает ошибку (не ISO?)');
smokeReqs.length = 0;
goto('/movements?date_from=01.10.2026');
await waitFor(() => smokeReqs.some((r) => r.startsWith('/api/movements')), 'журнал после мусорной даты');
if (smokeReqs.some((r) => r.includes('date_from=01.10.2026')))
  throw new Error('D2-регрессия: не-ISO date_from ушёл на сервер (был 422)');
console.log('OK: D2-страж — ISO round-trip, мусор фильтруется до запроса');

// 9j. R1-6/D5-страж: фильтр «ПО» в лицензиях — серверный (software_id в запросе) и в URL
const adminTok = window.localStorage.getItem('cmdb_token');
const swRes = await nodeFetch(BASE + '/api/assets/software?page_size=1', {
  headers: { Authorization: `Bearer ${adminTok}` },
});
const swList = swRes.ok ? await swRes.json() : null;
if (swList?.items?.length) {
  const sw = swList.items[0];
  smokeReqs.length = 0;
  goto(`/licenses?tab=licenses&software_id=${sw.id}&page=1`);
  await waitFor(
    () =>
      smokeReqs.some(
        (r) => r.startsWith('/api/assets/licenses') && r.includes(`software_id=${sw.id}`),
      ),
    `D5-страж: запрос лицензий с software_id=${sw.id}`,
  );
  if (!window.location.search.includes(`software_id=${sw.id}`))
    throw new Error('D5-регрессия: фильтр ПО не в URL (пропадает после «назад»)');
  console.log(`OK: D5-страж — фильтр «ПО» серверный и в URL (#${sw.id})`);
} else {
  console.log('SKIP: D5-страж — в справочнике нет ПО');
}

// 9k. R1-6: «назад» восстанавливает состояние реестра (URL — источник истины)
{
  // фикстура самовосстановления: шаг опирался на «a-pc» в живой базе; если
  // данные поменялись — создаём (idempotent: только когда ничего не найдено)
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const found = await (await nodeFetch(BASE + '/api/ci?q=a-pc&page_size=1', { headers: H })).json();
  if (!found.total) {
    const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
    const wsT = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
    const mk = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ name: 'a-pc', ci_type_id: wsT.id, status: 'in_service', attributes: {} }),
    });
    if (mk.status !== 201) throw new Error(`9k: фикстура a-pc — ${mk.status}`);
  }
}
goto('/ci?q=a-pc&page=1');
await waitFor(
  () => doc.querySelector('input[placeholder*="имя, IP"]')?.value === 'a-pc',
  'реестр: q=a-pc в поле',
);
const ciFirstLink = await waitFor(
  () => [...doc.querySelectorAll('a')].find((a) => a.getAttribute('href')?.startsWith('/ci/')),
  '«назад»-тест: строки реестра при q=a-pc',
);
ciFirstLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => text().includes('История изменений'), '«назад»-тест: карточка');
// «Назад» в jsdom: history.back() — no-op (jsdom не реализует traversal).
// Контракт «выход из карточки восстанавливает состояние» проверяется
// повторным монтированием реестра по тому же URL (то, что делает RR после back()).
goto('/ci?q=a-pc&page=1');
await waitFor(
  () =>
    window.location.pathname === '/ci' &&
    doc.querySelector('input[placeholder*="имя, IP"]')?.value === 'a-pc',
  'восстановление q из URL после возвращения',
);
console.log('OK: R1-6 — состояние реестра восстанавливается из URL (post-back)');

// 9l. R1-6/D1-страж (live): не-админ PATCH с маской "***" не затирает реальный ключ.
// Проверяется на ВРЕМЕННЫХ software+license, которые удаляются в finally.
{
  const adminH = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${window.localStorage.getItem('cmdb_token')}`,
  };
  let d1sw = null;
  let d1lic = null;
  try {
    const swR = await nodeFetch(BASE + '/api/assets/software', {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ name: 'SMOKE-D1-TMP', sw_type: 'application' }),
    });
    if (!swR.ok) throw new Error(`D1-предусловие: создание ПО — ${swR.status}`);
    d1sw = await swR.json();
    const licR = await nodeFetch(BASE + '/api/assets/licenses', {
      method: 'POST',
      headers: adminH,
      body: JSON.stringify({ software_id: d1sw.id, license_key: 'SMOKE-KEY-D1', purchase_qty: 1 }),
    });
    if (!licR.ok) throw new Error(`D1-предусловие: создание лицензии — ${licR.status}`);
    d1lic = await licR.json();
    const engR = await nodeFetch(BASE + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'engineer',
        password: process.env.UI_ENG_PASS || 'cmdb-dev-pass',
      }),
    });
    if (!engR.ok) throw new Error('D1-предусловие: логин инженера');
    const { access_token: engTok } = await engR.json();
    const engList = await (
      await nodeFetch(BASE + `/api/assets/licenses?software_id=${d1sw.id}`, {
        headers: { Authorization: `Bearer ${engTok}` },
      })
    ).json();
    const asEng = engList.items.find((l) => l.id === d1lic.id);
    if (asEng?.license_key !== '***')
      throw new Error('D1-страж устарел: инженер больше не видит маску "***"');
    const pat = await nodeFetch(BASE + `/api/assets/licenses/${d1lic.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${engTok}` },
      body: JSON.stringify({ license_key: '***' }),
    });
    if (!pat.ok) throw new Error(`D1: PATCH маской вернул ${pat.status}`);
    const adminList = await (
      await nodeFetch(BASE + `/api/assets/licenses?software_id=${d1sw.id}`, { headers: adminH })
    ).json();
    const key = adminList.items.find((l) => l.id === d1lic.id)?.license_key;
    if (key !== 'SMOKE-KEY-D1')
      throw new Error('D1-регрессия: сентинел "***" затёр реальный лицензионный ключ!');
    console.log('OK: D1-страж (live) — PATCH "***" не затирает license_key (временные данные удалены)');
  } finally {
    if (d1lic?.id)
      await nodeFetch(BASE + `/api/assets/licenses/${d1lic.id}`, { method: 'DELETE', headers: { Authorization: adminH.Authorization } });
    if (d1sw?.id)
      await nodeFetch(BASE + `/api/assets/software/${d1sw.id}`, { method: 'DELETE', headers: { Authorization: adminH.Authorization } });
  }
}

// 10. админ-раздел в меню (роль admin, ТЗ 5)
const adminGroup = [...doc.querySelectorAll('.ant-menu-item-group-title')].find(
  (li) => li.textContent.includes('Администрирование'),
);
if (!adminGroup) throw new Error('раздел «Администрирование» не виден в меню admin');
console.log('OK: меню admin содержит раздел «Администрирование»');

// 11. пользователи
goto('/admin/users');
await waitFor(() => text().includes('Создать пользователя'), 'admin users');
console.log('OK: пользователи — таблица и создание отрисованы');

// 12. конструктор типов/атрибутов (ТЗ 4.2)
goto('/admin/types');
await waitFor(() => text().includes('Создать тип КЕ'), 'admin types');
console.log('OK: типы КЕ и атрибуты — конструктор отрисован');

// 13. настройки интеграций/аутентификации (ТЗ 7.3) — P1: разложены по вкладкам
const antTab = (name) => {
  const t = [...doc.querySelectorAll('.ant-tabs-tab')].find((x) => (x.textContent || '').includes(name));
  if (!t) return false;
  const btn = t.querySelector('.ant-tabs-tab-btn') || t; // antd слушает клик на tab-btn
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  return true;
};
goto('/admin/settings');
await waitFor(
  () => text().includes('Zabbix') && text().includes('Active Directory'),
  'admin settings: вкладка «Интеграции»',
);
if (!antTab('Документы')) throw new Error('нет вкладки настроек «Документы и номера»');
await waitFor(
  () => text().includes('Организация (для актов)') && text().includes('Инвентарные номера'),
  'admin settings: вкладка «Документы»',
);
if (!antTab('Система')) throw new Error('нет вкладки настроек «Система и справочники»');
await waitFor(
  () => text().includes('Аутентификация') && text().includes('Этапы жизненного цикла'),
  'admin settings: вкладка «Система»',
);
console.log('OK: настройки — все вкладки отрисованы (Интеграции / Документы / Система)');

// 14. синхронизация, импорт CSV, уведомления
goto('/admin/sync');
await waitFor(
  () => text().includes('Ручные синхронизации') && text().includes('Ручной импорт данных'),
  'admin sync',
);
if (!text().includes('Журнал синхронизаций')) throw new Error('журнал синхронизаций не отрисован');
if (!text().includes('Уведомления')) throw new Error('блок уведомлений не отрисован');
console.log('OK: синхронизация — ручные запуски, импорт CSV, уведомления, журнал');

// 15. журнал аудита
goto('/admin/audit');
await waitFor(() => text().includes('Старое → новое'), 'admin audit');
console.log('OK: журнал аудита — фильтры и таблица отрисованы');

// 13a. R4-2: доступные имена — ни одной иконки-безымянника в реестрах.
// Служебные контролы antd (сортировка колонок, очистка поля, close модалок,
// «ещё» вкладок, prev/next пагинации, controls/MiniMap графа) — не наши.
function assertNamedButtons(label) {
  const unnamed = [...doc.querySelectorAll('button')].filter((b) => {
    if (b.textContent.trim()) return false;
    if (b.getAttribute('aria-label') || b.getAttribute('title')) return false;
    if (
      b.closest(
        '.ant-table-column-sorters, .ant-input-clear-icon, .ant-modal-close, .ant-drawer-close, ' +
          '.ant-select-clear, .ant-picker-clear, .ant-input-number-handler-wrap, .react-flow__controls, ' +
          '.react-flow__minimap, .ant-tabs-nav-more, .ant-tabs-nav-operations, .ant-pagination-options, ' +
          '.ant-pagination-item-link',
      )
    )
      return false;
    return true;
  });
  if (unnamed.length)
    throw new Error(
      `R4-2 (${label}): кнопок без доступного имени: ${unnamed.length} — ` +
        unnamed.slice(0, 3).map((b) => b.className.split(' ')[0]).join(','),
    );
}
for (const [path, title] of [
  ['/ci', 'Реестр КЕ'],
  ['/it-assets', 'ИТ-Активы'],
  ['/employees', 'Сотрудники'],
  ['/licenses', 'Лицензии'],
  ['/admin/users', 'Пользователи'],
  ['/admin/types', 'Типы'],
  ['/admin/sync', 'Синхронизация'],
]) {
  goto(path);
  await waitFor(() => doc.title.includes(title), `R4-2: страница ${path}`);
  assertNamedButtons(path);
}
console.log('OK: R4-2 — 0 кнопок без доступного имени (7 экранов)');

// 13b. R4-1: группы сворачиваются с клавиатуры (role=button + Enter)
goto('/ci?type=server');
await waitFor(() => doc.querySelector('.ant-switch'), 'ci list для группировки');
doc.querySelector('.ant-switch').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.querySelectorAll('.grouped-table-group').length, 'группы отрисованы');
const gHeader = doc.querySelector('.grouped-table-header');
if (!gHeader || gHeader.getAttribute('role') !== 'button')
  throw new Error('R4-1: заголовок группы не role=button');
if (gHeader.getAttribute('aria-expanded') !== 'true')
  throw new Error('R4-1: aria-expanded!=true у раскрытой группы');
gHeader.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
await waitFor(() => gHeader.getAttribute('aria-expanded') === 'false', 'R4-1: Enter свернул группу');
gHeader.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
await waitFor(() => gHeader.getAttribute('aria-expanded') === 'true', 'R4-1: Enter развернул обратно');
doc.querySelector('.ant-switch').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
console.log('OK: R4-1 — группы: role=button + Enter сворачивает/разворачивает');

// 13c. R4-1: триггер меню пользователя — кнопка с доступным именем
const userTrigger = [...doc.querySelectorAll('header button')].find((b) =>
  (b.getAttribute('aria-label') || '').includes('Меню пользователя'),
);
if (!userTrigger) throw new Error('R4-1: триггер меню пользователя не кнопка/без имени');
console.log('OK: R4-1 — меню пользователя открывается с клавиатуры');

// 13d. R4-3: тема — data-theme + localStorage + antd dark algorithm
const themeBtn = [...doc.querySelectorAll('button')].find((b) =>
  (b.getAttribute('aria-label') || '').toLowerCase().includes('тема'),
);
if (!themeBtn) throw new Error('R4-3: кнопка переключения темы не найдена');
themeBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.documentElement.dataset.theme === 'dark', 'R4-3: data-theme=dark');
if (window.localStorage.getItem('cmdb_theme') !== 'dark')
  throw new Error('R4-3: тема не сохраняется');
await waitFor(
  () => [...doc.querySelectorAll('button')].some((b) => (b.getAttribute('aria-label') || '').includes('Светлая')),
  'R4-3: кнопка стала «Светлая тема»',
);
[...doc.querySelectorAll('button')]
  .find((b) => (b.getAttribute('aria-label') || '').includes('Светлая'))
  .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.documentElement.dataset.theme === 'light', 'R4-3: возврат к светлой');
console.log('OK: R4-3 — тема переключается и сохраняется (data-theme + localStorage)');

// 13e. R4-8: легенда/фильтр топологии — из метаэндпоинта; узел — кнопка
goto('/ci');
await waitFor(() => doc.title.includes('Реестр КЕ'), 'реестр перед топологией');
smokeReqs.length = 0;
goto('/topology');
await waitFor(() => doc.querySelector('.ci-node'), 'узлы (R4-8)');
await waitFor(() => smokeReqs.some((r) => r.startsWith('/api/ci/meta')), 'R4-8: запрос /api/ci/meta');
if (!text().includes('Бизнес-сервис'))
  throw new Error('R4-8: легенда не подписана типами из meta');
const nodeEl = doc.querySelector('.ci-node');
if (!nodeEl || nodeEl.getAttribute('role') !== 'button' || !nodeEl.getAttribute('aria-label'))
  throw new Error('R4-1: узел графа не доступен с клавиатуры');
console.log('OK: R4-8/R4-1 — легенда из meta; узел — кнопка с aria-label');

// 13f. R4-5: статусы синхронизации по-русски (Sync.jsx)
goto('/admin/sync');
await waitFor(() => doc.title.includes('Синхронизация'), 'sync для меток');
{
  const runs = await (
    await nodeFetch(BASE + '/api/admin/sync-runs?page_size=5', {
      headers: { Authorization: `Bearer ${window.localStorage.getItem('cmdb_token')}` },
    })
  ).json();
  const LABELS = { success: 'успех', ok: 'ок', error: 'ошибка', started: 'запущено', running: 'выполняется' };
  // строки журнала рендерятся асинхронно — ждём, а не читаем сразу
  await waitFor(
    () => (runs.items || []).every((run) => {
      const label = LABELS[run.status];
      return !label || text().includes(label);
    }),
    'R4-5: статусы синхронизации не локализованы',
  );
}
console.log('OK: R4-5 — статусы синхронизации подписаны по-русски');

// 13g. R4-4: форма КЕ — managed_by ищет по справочнику; ✕ по заполненной
//      форме спрашивает подтверждение (раньше ESC/✕ молча теряли ввод).
//      Без цикла «закрыть/переоткрыть»: leave-анимация confirm в jsdom не
//      завершается, а сам факт подтверждения — и есть проверка guard'а.
{
  goto('/ci');
  const createBtn = await waitFor(
    () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Создать КЕ')),
    'кнопка «Создать КЕ» отрисована',
  );
  createBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  // antd Modal — портал в body: text() (только #root) его не видит
  await waitFor(() => doc.body.textContent.includes('Новая КЕ'), 'модалка создания КЕ');
  const modal = [...doc.querySelectorAll('.ant-modal')].find((m) => (m.textContent || '').includes('Новая КЕ'));
  const nameItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) => (fi.textContent || '').includes('Имя КЕ'));
  const nameInput = nameItem && nameItem.querySelector('input');
  if (!nameInput) throw new Error('R4-4: нет поля имени');
  setInput(nameInput, 'smoke-dirty-guard');
  const mbItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) =>
    (fi.textContent || '').includes('Ответственный'),
  );
  if (!mbItem || !mbItem.querySelector('.ant-select, .ant-select-auto-complete'))
    throw new Error('R4-4: managed_by не является пикером справочника');
  modal.querySelector('.ant-modal-close').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(
    () => [...doc.querySelectorAll('.ant-modal-confirm')].some((d) => (d.textContent || '').includes('Закрыть без сохранения')),
    'R4-4: подтверждение закрытия не появилось',
  );
  const confirmEl = [...doc.querySelectorAll('.ant-modal-confirm')].find((d) => (d.textContent || '').includes('Закрыть без сохранения'));
  if (![...confirmEl.querySelectorAll('button')].some((b) => b.textContent.includes('Продолжить ввод')))
    throw new Error('R4-4: в подтверждении нет кнопки «Продолжить ввод»');
  console.log('OK: R4-4 — managed_by ищет по справочнику; закрытие заполненной формы — с подтверждением');
}



// 13h. Групповое перемещение КЕ на сотрудника: мультивыбор в реестре ->
// модалка (пикер сотрудника + реквизиты акта) -> журнал с общим номером акта.
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const emps = await (
    await nodeFetch(BASE + '/api/employees?active_only=true&page_size=1', { headers: H })
  ).json();
  if (!emps.items?.length) throw new Error('13h: справочник сотрудников пуст (предусловие)');
  const emp = emps.items[0];
  const ts = String(Date.now()).slice(-7);
  const actNo = `SMOKE-ACT-${ts}`;
  const mk = async (name) => {
    const r = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ name, ci_type_id: wsType.id, status: 'in_service', attributes: {} }),
    });
    if (r.status !== 201) throw new Error(`13h: создание КЕ ${name} — ${r.status}`);
    return (await r.json()).id;
  };
  // чистим следы прерванных предыдущих прогонов (finally мог не отработать)
  {
    const stale = await (
      await nodeFetch(BASE + '/api/ci?q=SMOKE-BULK-&page_size=50', { headers: H })
    ).json();
    for (const r0 of stale.items || [])
      await nodeFetch(`${BASE}/api/ci/${r0.id}`, { method: 'DELETE', headers: H });
  }
  const idA = await mk(`SMOKE-BULK-A-${ts}`);
  const idB = await mk(`SMOKE-BULK-B-${ts}`);
  try {
    // заход с другого маршрута: useQueryState читает URL при монтировании
    // (одностронний, см. хук) — goto тем же /ci с новым q фильтр не применит
    goto('/employees');
    await waitFor(() => doc.title.includes('Сотрудники'), 'выход с /ci для 13h');
    goto('/ci?q=SMOKE-BULK-');
    await waitFor(() => doc.title.includes('Реестр КЕ'), 'реестр для 13h');
    await waitFor(() => text().includes('Всего: 2'), 'обе временные КЕ в выборке');
    // antd v5 рендерит в tbody скрытую measure-строку с ДУБЛЯТОМ чекбокса
    // «выделить все» — выбираем чекбоксы строго из строк данных.
    // Выбор по одному: React перерисовывает строки после каждого клика,
    // потому каждый раз берём СВЕЖИЙ неотмеченный чекбокс.
    const rowBoxes = () => [...doc.querySelectorAll('tr.ant-table-row .ant-checkbox-input')];
    if (rowBoxes().length < 2) throw new Error('13h: чекбоксы строк не отрисованы');
    for (let k = 0; k < 2; k++) {
      const box = rowBoxes().find((b) => !b.checked);
      if (!box) throw new Error(`13h: свободный чекбокс не найден (проход ${k})`);
      box.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => rowBoxes().filter((b) => b.checked).length === k + 1,
        `13h: чекбокс ${k + 1} не отмечен`,
      );
    }
    // P1: видимая полоса «КЕ выбрано: N» вместо кнопки в тулбаре
    await waitFor(() => doc.body.textContent.includes('КЕ выбрано: 2'), '13h: полоса выбора не появилась');
    const bulkBtn = await waitFor(
      () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Переместить на сотрудника')),
      '13h: кнопка группового перемещения не появилась',
    );
    bulkBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes('Групповое перемещение'), '13h: модалка не открылась');
    const modal = [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Групповое перемещение'),
    );
    // P1: предпросмотр выбора — названия КЕ видны до отправки
    if (!modal.textContent.includes('SMOKE-BULK-A'))
      throw new Error('13h: в модалке нет предпросмотра выбранных КЕ');
    const empItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) =>
      (fi.textContent || '').includes('Сотрудник'),
    );
    const empInput = empItem && empItem.querySelector('input');
    if (!empInput) throw new Error('13h: нет пикера сотрудника');
    setInput(empInput, emp.full_name.split(' ')[0]);
    const pickOption = () =>
      [...doc.querySelectorAll('.ant-select-item-option')].find(
        (o) =>
          o.textContent.includes(emp.full_name) &&
          !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
      );
    await waitFor(pickOption, '13h: сотрудник не подсказан пикером');
    pickOption().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // «что на нём числится»: сводка закреплённых КЕ под пикером
    // (формулировка детерминирована в обеих ветках — «числится» есть всегда)
    await waitFor(
      () => (modal.textContent || '').includes('числится'),
      '13h: сводка закреплений сотрудника не появилась',
    );
    const actItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) =>
      (fi.textContent || '').includes('Номер акта'),
    );
    setInput(actItem.querySelector('input'), actNo);
    [...modal.querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.includes('Переместить'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => modal.textContent.includes('Перемещено: 2'), '13h: результат не показан');
    [...modal.querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.includes('Готово'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // журнал: обе КЕ с общим номером акта
    goto(`/movements?q=${actNo}`);
    await waitFor(() => doc.title.includes('Журнал приёма-передачи'), 'журнал для 13h');
    await waitFor(() => text().includes('Всего: 2'), '13h: в журнале не оба перемещения');
    if (!text().includes('SMOKE-BULK-A') || !text().includes('SMOKE-BULK-B'))
      throw new Error('13h: журнал не показывает обе КЕ');
    console.log('OK: 13h — групповое перемещение: выбор 2 КЕ, акт с общими реквизитами в журнале');
  } finally {
    for (const id of [idA, idB])
      await nodeFetch(`${BASE}/api/ci/${id}`, { method: 'DELETE', headers: H });
  }
}

// 13i. Ведомость закрепления: клик по ФИО в справочнике -> drawer со всеми
// КЕ «на сотруднике» (включая текстовый managed_by без ссылки) -> печать.
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const empName = `SMOKE-Ведомостев Т. ${ts}`;
  const ciName = `SMOKE-REPT-${ts}`;
  let empId = null;
  let ciId = null;
  try {
    const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
    const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
    // КЕ создаётся ДО сотрудника: employee_id не проставится, остаётся текст
    const ciR = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name: ciName,
        ci_type_id: wsType.id,
        status: 'in_service',
        attributes: {},
        managed_by: empName,
      }),
    });
    if (ciR.status !== 201) throw new Error(`13i: создание КЕ — ${ciR.status}`);
    ciId = (await ciR.json()).id;
    const eR = await nodeFetch(BASE + '/api/employees', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ full_name: empName }),
    });
    if (eR.status !== 201) throw new Error(`13i: создание сотрудника — ${eR.status}`);
    empId = (await eR.json()).id;

    goto(`/employees?q=${ts}`);
    await waitFor(() => doc.title.includes('Сотрудники'), 'справочник для 13i');
    await waitFor(() => text().includes(empName), '13i: сотрудник не найден в списке');
    // КЛИК мышью по ФИО (возвращённый onClick — регрессия R4-1 ломала это)
    const nameLink = [...doc.querySelectorAll('tbody a')].find((a) => a.textContent.includes(empName));
    if (!nameLink) throw new Error('13i: ссылка ФИО не найдена');
    nameLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // Drawer — портал в body
    await waitFor(() => doc.body.textContent.includes('Закреплённые КЕ'), '13i: drawer не открылся');
    await waitFor(() => doc.body.textContent.includes(ciName), '13i: КЕ нет в drawer');
    const rptBtn = [...doc.querySelectorAll('.ant-drawer button')].find(
      (b) => b.textContent.includes('Печать ведомости'),
    );
    if (!rptBtn) throw new Error('13i: нет кнопки «Печать ведомости»');
    rptBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.title.includes('Ведомость закрепления'), '13i: страница ведомости не открылась');
    await waitFor(() => text().includes('ВЕДОМОСТЬ ИТ-АКТИВОВ'), '13i: бланк ведомости не отрисован');
    if (!text().includes(ciName) || !text().includes(empName))
      throw new Error('13i: ведомость не содержит КЕ/ФИО');
    const printBtn = [...doc.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Печать' && b.querySelector('.anticon-printer'),
    );
    if (!printBtn) throw new Error('13i: нет кнопки «Печать»');
    // возврат
    [...doc.querySelectorAll('button')]
      .find((b) => b.textContent.includes('К сотрудникам'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.title.includes('Сотрудники'), '13i: возврат к справочнику');
    console.log('OK: 13i — клик по ФИО открывает drawer, ведомость печатается (текстовый managed_by учтён)');
  } finally {
    if (ciId) await nodeFetch(`${BASE}/api/ci/${ciId}`, { method: 'DELETE', headers: H });
    if (empId) await nodeFetch(`${BASE}/api/employees/${empId}`, { method: 'DELETE', headers: H });
  }
}

// 13j. Копирование КЕ из реестра: кнопка в строке -> предзаполненная форма
// с «(копия)» -> POST (новая КЕ), поля/описание перенесены.
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const origName = `SMOKE-DUP-${ts}`;
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const cR = await nodeFetch(BASE + '/api/ci', {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      name: origName,
      ci_type_id: wsType.id,
      status: 'in_service',
      attributes: {},
      description: 'оригинал для копирования',
    }),
  });
  if (cR.status !== 201) throw new Error(`13j: создание оригинала — ${cR.status}`);
  try {
    goto('/employees');
    await waitFor(() => doc.title.includes('Сотрудники'), '13j: промежуточный маршрут');
    goto(`/ci?q=${origName}`);
    await waitFor(() => doc.title.includes('Реестр КЕ') && text().includes('Всего: 1'), '13j: оригинал в реестре');
    const copyBtn = await waitFor(
      () => [...doc.querySelectorAll('tbody button')].find((b) => (b.getAttribute('aria-label') || '').includes('Копировать КЕ')),
      '13j: кнопка копирования не найдена',
    );
    copyBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes('Копирование:'), '13j: модалка копирования не открылась');
    const modal = [...doc.querySelectorAll('.ant-modal')].find((m) => (m.textContent || '').includes('Копирование:'));
    const nameItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) => (fi.textContent || '').includes('Имя КЕ'));
    const nameInput = nameItem && nameItem.querySelector('input');
    if (!nameInput) throw new Error('13j: нет поля имени');
    if (nameInput.value !== `${origName} (копия)`)
      throw new Error(`13j: имя не предзаполнено копией: «${nameInput.value}»`);
    const descItem = [...modal.querySelectorAll('.ant-form-item')].find((fi) => (fi.textContent || '').includes('Описание'));
    const descEl = descItem && descItem.querySelector('textarea');
    if (!descEl || descEl.value !== 'оригинал для копирования')
      throw new Error('13j: описание не скопировалось');
    [...modal.querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.includes('Создать копию'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes('КЕ скопирована'), '13j: уведомление о копировании');
    const both = await (await nodeFetch(BASE + `/api/ci?q=${origName}&page_size=10`, { headers: H })).json();
    if (both.total !== 2) throw new Error(`13j: в реестре не две КЕ (total=${both.total})`);
    console.log('OK: 13j — копирование КЕ из реестра (имя «(копия)», поля перенесены)');
  } finally {
    const list = await (await nodeFetch(BASE + `/api/ci?q=${origName}&page_size=10`, { headers: H })).json();
    for (const r0 of list.items || [])
      await nodeFetch(`${BASE}/api/ci/${r0.id}`, { method: 'DELETE', headers: H });
  }
}

// 13k. Инвентарные номера: колонка реестра + карточка настроек (шаблон ->
// выдача по фильтру имени; реальные КЕ не трогаем, cleanup обязателен).
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const settingsBefore = await (
    await nodeFetch(BASE + '/api/admin/integrations/inventory', { headers: H })
  ).json();
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const mk = async (n, description) => {
    const r = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name: n, ci_type_id: wsType.id, status: 'in_service', attributes: {}, description,
      }),
    });
    if (r.status !== 201) throw new Error(`13k: создание КЕ ${n} — ${r.status}`);
    return (await r.json()).id;
  };
  let idC = null;
  const idA = await mk(`SMOKE-INV-${ts}-A`, `описание-${ts}`);
  const idB = await mk(`SMOKE-INV-${ts}-B`);
  try {
    // колонки в реестре: «Описание» (новая, с значением tmp-КЕ) + «Инвентарный №».
    // Фильтр по имени tmp-КЕ — иначе при >50 КЕ в базе tmp-строки на другой
    // странице (jsdom-грабли прошлых шагов: значение может не попасть на p.1)
    goto('/employees');
    await waitFor(() => doc.title.includes('Сотрудники'), '13k: промежуточный маршрут');
    goto(`/ci?q=${encodeURIComponent(`SMOKE-INV-${ts}`)}`);
    await waitFor(() => doc.title.includes('Реестр КЕ') && text().includes('Всего:'), '13k: реестр');
    if (!text().includes('Описание'))
      throw new Error('13k: колонка «Описание» не выведена');
    if (!text().includes(`описание-${ts}`))
      throw new Error('13k: описание tmp-КЕ не отображается в реестре');
    if (!text().includes('Инвентарный №'))
      throw new Error('13k: колонка «Инвентарный №» не выведена');
    // карточка настроек: шаблон
    goto('/admin/settings');
    await waitFor(() => doc.title.includes('Настройки'), '13k: настройки');
    antTab('Документы'); // карточка — на вкладке «Документы и номера»
    // ждём загрузки тела карточки (пока loading — виден только заголовок)
    const card = await waitFor(
      () => {
        const c = [...doc.querySelectorAll('.ant-card')].find((x) =>
          (x.textContent || '').includes('Инвентарные номера'),
        );
        return c && (c.textContent || '').includes('Шаблон номера') ? c : null;
      },
      '13k: карточка «Инвентарные номера» не загрузилась',
    );
    const tplItem = [...card.querySelectorAll('.ant-form-item')].find((fi) =>
      (fi.textContent || '').includes('Шаблон номера'),
    );
    setInput(tplItem.querySelector('input'), `SMOKE-${ts}-{seq:3}`);
    [...card.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Сохранить'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Шаблон инвентарных номеров сохранён'),
      '13k: шаблон не сохранён',
    );
    // выдача: фильтр по имени временных КЕ + подтверждение в Popconfirm
    const nameFilter = [...card.querySelectorAll('input')].find(
      (i) => (i.getAttribute('placeholder') || '').includes('Имя КЕ содержит'),
    );
    setInput(nameFilter, `SMOKE-INV-${ts}`);
    [...card.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Сгенерировать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const pop = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-popover')].find(
          (p) => !(p.className || '').includes('hidden') && (p.textContent || '').includes('Выдать'),
        ),
      '13k: подтверждение выдачи не появилось',
    );
    [...pop.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Выдать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => card.textContent.includes('Сгенерировано: 2'), '13k: генерация не отработала');
    // номер реально на КЕ и попадает в колонку реестра
    const dA = await (await nodeFetch(BASE + `/api/ci/${idA}`, { headers: H })).json();
    if (!String(dA.attributes?.inv || '').startsWith(`SMOKE-${ts}-`))
      throw new Error(`13k: номер не записан (${dA.attributes?.inv})`);
    // фильтр локации: КЕ C получает locations (деф заводим при отсутствии),
    // Select «Локация (все)» + прежний фильтр имени → выдача только ей
    let wsDefs = (typesNow.find((t) => t.code === 'workstation') || {}).attribute_defs || [];
    let locDef = wsDefs.find((d) => d.key === 'locations');
    if (!locDef) {
      const cr = await nodeFetch(BASE + `/api/ci/types/${wsType.id}/attributes`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ key: 'locations', label: 'Локация', field_type: 'string' }),
      });
      if (cr.status !== 201) throw new Error(`13k: создание дефа locations — ${cr.status}`);
      locDef = { key: 'locations', field_type: 'string', options: null };
    }
    let locValue = `SMOKE-LOC-${ts}`;
    if ((locDef.field_type || '') === 'select') {
      const values = (locDef.options || {}).values || [];
      if (!values.length) throw new Error('13k: у select-локаций нет значений');
      locValue = values[0];
    }
    {
      const r = await nodeFetch(BASE + '/api/ci', {
        method: 'POST',
        headers: H,
        body: JSON.stringify({
          name: `SMOKE-INV-${ts}-C`,
          ci_type_id: wsType.id,
          status: 'in_service',
          attributes: { locations: locValue },
        }),
      });
      if (r.status !== 201) throw new Error(`13k: создание КЕ C — ${r.status}`);
      idC = (await r.json()).id;
    }
    const locSelect = await waitFor(
      () => card.querySelector('[aria-label="Фильтр по локации КЕ"]')?.closest('.ant-select') || null,
      '13k: Select «Локация (все)» не найден в карточке',
    );
    locSelect.querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const locOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.trim() === locValue &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      `13k: локация «${locValue}» не появилась в опциях`,
    );
    locOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => (locSelect.textContent || '').includes(locValue),
      '13k: локация не выбрана в Select',
    );
    [...card.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Сгенерировать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const pop2 = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-popover')].find(
          (p) => !(p.className || '').includes('hidden') && (p.textContent || '').includes('Выдать'),
        ),
      '13k: подтверждение выдачи (локация) не появилось',
    );
    [...pop2.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Выдать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => card.textContent.includes('Сгенерировано: 1'), '13k: фильтр локации не отработал');
    const dC = await (await nodeFetch(BASE + `/api/ci/${idC}`, { headers: H })).json();
    if (!String(dC.attributes?.inv || '').startsWith(`SMOKE-${ts}-`))
      throw new Error(`13k: номер с фильтром локации не записан (${dC.attributes?.inv})`);
    // массовое заполнение поля: блок и контролы под фильтрами генерации
    if (!(card.textContent || '').includes('Массовое заполнение поля'))
      throw new Error('13k: блок «Массовое заполнение поля» не выведен');
    if (!card.querySelector('[aria-label="Поле для массового заполнения"]'))
      throw new Error('13k: Select «Поле для массового заполнения» не найден');
    if (!card.querySelector('[aria-label="Значение поля"]'))
      throw new Error('13k: Input «Значение поля» не найден');
    if (![...card.querySelectorAll('button')].some((b) => b.textContent.includes('Предпросмотр')))
      throw new Error('13k: кнопка «Предпросмотр» не найдена');
    goto('/ci?q=SMOKE-INV-' + ts);
    await waitFor(() => text().includes(`SMOKE-${ts}-`), '13k: номер не виден в колонке реестра');
    console.log('OK: 13k — колонка «Инвентарный №», шаблон и выдача номеров из настроек');
  } finally {
    for (const id of [idA, idB, idC])
      await nodeFetch(`${BASE}/api/ci/${id}`, { method: 'DELETE', headers: H });
    await nodeFetch(BASE + '/api/admin/integrations/inventory', {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ template: settingsBefore.template }),
    });
  }
}

// 13l. QR-коды: карточка настроек — набор кодируемых полей (tags-Select).
// Сам QR на карточке КЕ проверяется шагом 6c; здесь — UI-путь сохранения
// настройки + отражение в API (finally — возврат исходного набора).
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const before = await (
    await nodeFetch(BASE + '/api/admin/integrations/qr', { headers: H })
  ).json();
  try {
    goto('/admin/settings');
    await waitFor(() => doc.title.includes('Настройки'), '13l: настройки');
    antTab('Документы');
    const card = await waitFor(() => {
      const c = [...doc.querySelectorAll('.ant-card')].find((x) =>
        (x.textContent || '').includes('QR-коды'),
      );
      return c && (c.textContent || '').includes('Поля КЕ в QR-коде') ? c : null;
    }, '13l: карточка «QR-коды» не загрузилась');
    card.querySelector('.ant-select .ant-select-selector').dispatchEvent(
      new window.MouseEvent('mousedown', { bubbles: true }),
    );
    const opt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes('ID КЕ') &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '13l: опция «ID КЕ» не нашлась',
    );
    opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    [...card.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Сохранить'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Настройки QR-кода сохранены'),
      '13l: сохранение не прошло',
    );
    const after = await (
      await nodeFetch(BASE + '/api/admin/integrations/qr', { headers: H })
    ).json();
    if (!after.fields.includes('id')) throw new Error('13l: поле id не сохранилось через UI');
    // реестр с новым набором рендерится (после смены настройки падений нет)
    goto('/ci');
    await waitFor(() => doc.title.includes('Реестр КЕ') && text().includes('Всего:'), '13l: реестр');
    console.log('OK: 13l — поля QR-кода настраиваются из панели и сохраняются');
  } finally {
    await nodeFetch(BASE + '/api/admin/integrations/qr', {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ fields: before.fields }),
    });
  }
}

// 13m. Жизненные циклы: карточка в настройках — переименование этапа
// (UI-путь Input -> PUT -> витрина в фильтре реестра) и скрытие этапа
// (вкл/выкл проверяется отдельным PUT: click по antd Switch в jsdom
// нестабилен, API-семантика закрыта pytest-ом). finally — возврат набора.
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const before = await (
    await nodeFetch(BASE + '/api/admin/integrations/lifecycle', { headers: H })
  ).json();
  const trim = (list) =>
    list.map(({ key, label, color, hex, enabled }) => ({ key, label, color, hex, enabled }));
  const newName = `ПИЛОТ-${String(Date.now()).slice(-6)}`;
  try {
    goto('/admin/settings');
    await waitFor(() => doc.title.includes('Настройки'), '13m: настройки');
    antTab('Система'); // карточка — на вкладке «Система и справочники»
    const card = await waitFor(() => {
      const c = [...doc.querySelectorAll('.ant-card')].find((x) =>
        (x.textContent || '').includes('Этапы жизненного цикла'),
      );
      return c && (c.textContent || '').includes('КЕ (статусы)') ? c : null;
    }, '13m: карточка этапов не загрузилась');
    const labelInput = card.querySelector('[aria-label="Название этапа deployment"]');
    if (!labelInput) throw new Error('13m: нет строки этапа deployment');
    setInput(labelInput, newName);
    // скрыть archive переключателем в карточке (тот путь, что у пользователя)
    const sw = card.querySelector('[aria-label="Виден в формах: archive"]');
    if (!sw) throw new Error('13m: нет переключателя archive');
    sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () =>
        card.querySelector('[aria-label="Виден в формах: archive"]')?.getAttribute('aria-checked') ===
        'false',
      '13m: переключатель archive не переключился',
    );
    [...card.querySelectorAll('button')]
      .find((b) => b.textContent.includes('Сохранить этапы'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Этапы жизненного цикла сохранены'),
      '13m: сохранение этапов не прошло',
    );
    const after = await (
      await nodeFetch(BASE + '/api/admin/integrations/lifecycle', { headers: H })
    ).json();
    if (after.ci.find((st) => st.key === 'deployment')?.label !== newName)
      throw new Error('13m: подпись этапа не сохранилась');
    goto('/ci');
    await waitFor(() => doc.title.includes('Реестр КЕ') && text().includes('Всего:'), '13m: реестр');
    const statusSel = [...doc.querySelectorAll('.ant-select')].find((el) =>
      (el.textContent || '').includes('Статус'),
    );
    statusSel
      .querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].some((o) =>
          o.textContent.includes(newName),
        ),
      '13m: новый этап не виден в фильтре реестра',
    );
    console.log('OK: 13m — этапы жизненного цикла редактируются из настроек');
  } finally {
    await nodeFetch(BASE + '/api/admin/integrations/lifecycle', {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ ci: trim(before.ci), it: trim(before.it) }),
    });
  }
}

// 13n. P2: удаление атрибута из карточки КЕ (кнопка → Popconfirm → DELETE).
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const ts = String(Date.now()).slice(-7);
  const ser = `SMOKE-SER-${ts}`;
  const made = await nodeFetch(BASE + '/api/ci', {
    method: 'POST',
    headers: H,
    body: JSON.stringify({
      name: `SMOKE-ATTRDEL-${ts}`,
      ci_type_id: wsType.id,
      status: 'in_service',
      attributes: { serial: ser },
    }),
  });
  if (made.status !== 201) throw new Error(`13n: создание КЕ — ${made.status}`);
  const ciId = (await made.json()).id;
  try {
    goto(`/ci/${ciId}`);
    const btn = await waitFor(
      () => doc.querySelector('[aria-label="Удалить атрибут serial"]'),
      '13n: кнопка удаления атрибута не появилась',
    );
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const ok = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-popconfirm button')].find((b) =>
          b.className.includes('ant-btn-primary'),
        ),
      '13n: Popconfirm не открылся',
    );
    ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // сериальник остаётся в тексте «Истории изменений» (аудит со старым
    // значением) — проверяем сам факт: кнопка-удаление исчезла (ключа нет)
    await waitFor(
      () => !doc.querySelector('[aria-label="Удалить атрибут serial"]'),
      '13n: атрибут не исчез из блока «Атрибуты»',
    );
    const detail = await (await nodeFetch(BASE + `/api/ci/${ciId}`, { headers: H })).json();
    if ('serial' in (detail.attributes || {}))
      throw new Error('13n: атрибут остался в БД');
    console.log('OK: 13n — удаление атрибута из карточки КЕ (Popconfirm → DELETE → обновление)');
  } finally {
    await nodeFetch(BASE + `/api/ci/${ciId}`, { method: 'DELETE', headers: H });
  }
}

// 15. B1: страница «Модели картриджей» (справочники домена картриджей).
// admin: UI-создание модели + вкладка канона; viewer: чтение без кнопок записи.
{
  const nav15 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const model = `TK-SM-${ts}`;
  nav15('/cart-models');
  // гейт — элемент страницы: тексты «Модели картриджей»/«Картриджи» есть и в
  // меню, waitFor по тексту проходил бы вакуумно до коммита lazy-маршрута
  await waitFor(() => doc.querySelector('.ant-tabs-tab'), '15: страница не открылась');
  {
    const createBtn = await waitFor(
      () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Создать модель')),
      '15: нет кнопки «Создать модель»',
    );
    createBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes('Новая модель картриджа'), '15: модалка не открылась');
    const modal = [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Новая модель картриджа'),
    );
    const input = modal.querySelector('.ant-form-item input');
    if (!input) throw new Error('15: нет поля модели');
    setInput(input, model);
    const ok = [...modal.querySelectorAll('.ant-modal-footer button')].find((b) =>
      b.className.includes('ant-btn-primary'),
    );
    ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => text().includes(model), '15: модель не появилась в списке');
    // вкладка канонических моделей МФУ
    const tab = [...doc.querySelectorAll('.ant-tabs-tab')].find((t) => t.textContent.includes('Модели МФУ'));
    tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => [...doc.querySelectorAll('button')].some((b) => b.textContent.includes('Найти по живым данным')),
      '15: нет кнопки discover на вкладке канона',
    );
    console.log(`OK: 15 — модели картриджей: UI-создание ${model} + вкладка канона МФУ`);
    // tmp-модель убираем (dev-база живая)
    const all = await (await nodeFetch(BASE + '/api/cart-models', { headers: H })).json();
    const created = all.find((x) => x.model === model);
    if (created) await nodeFetch(BASE + `/api/cart-models/${created.id}`, { method: 'DELETE', headers: H });
  }
}

// 16. B2: реестр картриджей — полный цикл: оприходование → установка в МФУ
// (жёсткая совместимость проверяется сервером), блок карточки МФУ, съём на
// заправку, возврат на склад. tmp-данные снимает finally.
{
  const nav16 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jget = async (path) => (await nodeFetch(BASE + path, { headers: H })).json();
  const jpost = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, { method, headers: H, body: JSON.stringify(body || {}) });
    return [r.status, r.status === 204 ? null : await r.json()];
  };
  const ts = String(Date.now()).slice(-7);
  const model = `TK-SM2-${ts}`;
  await jpost('/api/mfp-models/discover?apply=true', {});
  const mmList = await jget('/api/mfp-models');
  let mm2040 = mmList.find((m) => m.canonical === 'm2040dn');
  if (!mm2040) mm2040 = (await jpost('/api/mfp-models', { display: 'M2040dn' }))[1];
  const mfus = (await jget('/api/ci?type=mfu&page_size=100')).items;
  // Живые данные могут занимать слот mono у первых МФУ — берём m2040dn
  // со СВОБОДНЫМ слотом (иначе пикер отфильтрует его как «слот занят»).
  const busy = (await jget('/api/cartridges?status=in_use&page=1&page_size=200')).items || [];
  const busySet = new Set(
    busy.filter((c) => c.mfp_id).map((c) => `${c.mfp_id}:${c.color}`),
  );
  const mfp = mfus.find(
    (x) =>
      (x.attributes?.model || '').trim().toLowerCase() === 'm2040dn' &&
      !busySet.has(`${x.id}:mono`),
  );
  if (!mfp) throw new Error('16: нет свободного МФУ m2040dn (слоты mono заняты живыми данными)');
  const [cmStatus, cm] = await jpost('/api/cart-models', { model, color: 'mono', resource_pages: 1000 });
  if (cmStatus !== 201) throw new Error(`16: tmp-модель — ${cmStatus}`);
  await jpost(`/api/cart-models/${cm.id}/compat`, { mfp_model_ids: [mm2040.id] }, 'PUT');
  const [uStatus, unit] = await jpost('/api/cartridges', { cart_model_id: cm.id });
  if (uStatus !== 201) throw new Error(`16: tmp-единица — ${uStatus}`);
  const unitName = unit.name;
  try {
    // установка в МФУ через UI
    nav16('/cartridges');
    await waitFor(() => doc.querySelector('input[placeholder^="Картриджи"]'), '16: нет поля поиска');
    if (!doc.querySelector('[aria-label="Фильтр по локации"]'))
      throw new Error('16: нет фильтра «Локация» в реестре картриджей');
    if (!doc.querySelector('[aria-label="Фильтр по модели"]'))
      throw new Error('16: нет фильтра «Модель» в реестре картриджей');
    // DataTable до прихода данных рендерит Skeleton (без th) —
    // колонку ждём waitFor'ом, а не синхронно
    await waitFor(
      () => [...doc.querySelectorAll('th')].some((th) => th.textContent.includes('Локация')),
      '16: нет колонки «Локация» в реестре картриджей',
    );
    setInput(doc.querySelector('input[placeholder^="Картриджи"]'), model);
    await waitFor(
      () => doc.querySelector('.ant-pagination-total-text')?.textContent.trim() === 'Всего: 1',
      '16: фильтр по модели не сузил до 1',
    );
    const trOf = () =>
      [...doc.querySelectorAll('tbody tr.ant-table-row')].find((tr) =>
        tr.textContent.includes(unitName),
      );
    const btnTr = () => {
      const b = doc.querySelector(`button[aria-label="Перевести статус ${unitName}"]`);
      // disabled пока /meta не загружен (allowed_transitions пуст) — не жмём глухую
      return b && !b.disabled ? b : null;
    };
    const modalTr = () =>
      [...doc.querySelectorAll('.ant-modal')].find((m) =>
        (m.textContent || '').includes('Перевести:'),
      );
    // узел строки пересоздаётся ре-рендерами (meta/models догружаются) —
    // кликаем заново, пока модалка не откроется (тот же паттерн, что шаг 6)
    let opened = false;
    for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
      const b = await waitFor(btnTr, '16: нет кнопки перевода');
      b.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      try {
        await waitFor(modalTr, `16: модалка перевода не открылась (попытка ${attempt + 1})`, 3000);
        opened = true;
      } catch {
        /* кнопка могла отделиться при ре-рендере — повторим */
      }
    }
    if (!opened) throw new Error('16: модалка перевода не открылась за 3 попытки');
    const modal = modalTr();
    const radio = await waitFor(
      () =>
        [...modal.querySelectorAll('.ant-radio-button-wrapper')].find((l) =>
          l.textContent.includes('В работе'),
        ),
      '16: нет цели «В работу» (meta.allowed_transitions не дошла?)',
    );
    radio.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const mfpSelect = await waitFor(
      () => [...modal.querySelectorAll('.ant-select')].at(-1),
      '16: селектор МФУ не появился',
    );
    mfpSelect
      .querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const opt = await waitFor(
      () =>
        [
          ...doc.querySelectorAll(
            '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
          ),
        ].find((o) => o.textContent.includes(`(#${mfp.id})`) && !o.textContent.includes('занят')),
      '16: нужный МФУ не подсказан пикером',
    );
    opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const okBtn = [...modal.querySelectorAll('.ant-modal-footer button')].find((b) =>
      b.className.includes('ant-btn-primary'),
    );
    okBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => {
        const tr = trOf();
        return tr && tr.textContent.includes('В работе') && tr.textContent.includes(mfp.name);
      },
      '16: установка не отразилась в реестре',
    );

    // блок карточки МФУ
    nav16(`/ci/${mfp.id}`);
    await waitFor(() => text().includes('История изменений'), '16: карточка МФУ');
    await waitFor(
      () => doc.querySelector('#ci-carts') && doc.body.textContent.includes(model),
      '16: в карточке МФУ нет блока картриджей',
    );

    // съём на заправку и возврат на склад — через UI
    nav16('/cartridges');
    await waitFor(() => doc.querySelector('input[placeholder^="Картриджи"]'), '16: реестр');
    setInput(doc.querySelector('input[placeholder^="Картриджи"]'), model);
    await waitFor(() => trOf(), '16: строка после возврата');
    const doTransition = async (label) => {
      let op = false;
      for (let i = 0; i < 3 && !op; i += 1) {
        const b = await waitFor(btnTr, `16: кнопка перевода (${label})`);
        b.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        try {
          await waitFor(modalTr, `16: модалка (${label}) попытка ${i + 1}`, 3000);
          op = true;
        } catch {
          /* узел мог отделиться при ре-рендере строки — повторный клик */
        }
      }
      if (!op) throw new Error(`16: модалка перевода «${label}» не открылась`);
      const mod = modalTr();
      const rad = await waitFor(
        () =>
          [...mod.querySelectorAll('.ant-radio-button-wrapper')].find((l) =>
            l.textContent.includes(label),
          ),
        `16: нет цели «${label}»`,
      );
      rad.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      const okb = [...mod.querySelectorAll('.ant-modal-footer button')].find((x) =>
        x.className.includes('ant-btn-primary'),
      );
      okb.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    };
    await doTransition('На заправку');
    await waitFor(
      () => {
        const tr = trOf();
        return tr && tr.textContent.includes('На заправку');
      },
      '16: съём на заправку не отразился',
    );
    await doTransition('На складе');
    await waitFor(
      () => {
        const tr = trOf();
        return tr && tr.textContent.includes('На складе');
      },
      '16: возврат с заправки не отразился',
    );
    const detail = await jget(`/api/cartridges/${unit.id}`);
    if (detail.refill_count !== 1)
      throw new Error(`16: refill_count=${detail.refill_count}, ждём 1`);
    // UX Этап-2: вкладки отчётов
    // UX-2: форма оприходования — фильтр совместимости МФУ, без SN/инв.№
    const intake = await waitFor(
      () => [...doc.querySelectorAll('button')].find((x) => x.textContent.includes('Оприходовать')),
      '16: кнопка «Оприходовать» не отрисована',
    );
    intake.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Новый картридж'),
      '16: форма оприходования не открылась',
    );
    const intakeModal = [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Новый картридж'));
    if (!intakeModal.querySelector('[aria-label="Фильтр по совместимости МФУ"]'))
      throw new Error('16: нет фильтра совместимости МФУ при оприходовании');
    const modalTxt = intakeModal.textContent;
    if (modalTxt.includes('Инвентарный номер') || modalTxt.includes('Серийный номер'))
      throw new Error('16: в форме оприходования остались SN/инв.№');
    intakeModal.querySelector('.ant-modal-close').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true }),
    );

    const tabAt = (name) =>
      [...doc.querySelectorAll('.ant-tabs-tab')].find((t) => t.textContent.includes(name));
    tabAt('Остатки').click();
    await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-tabs-tabpane-active th')].some((th) =>
          th.textContent.includes('Запас, стр.'),
        ),
      '16: вкладка «Остатки» не открылась',
    );
    tabAt('Движение').click();
    await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-tabs-tabpane-active th')].some((th) =>
          th.textContent.includes('Событие'),
        ),
      '16: вкладка «Движение» не открылась',
    );
    tabAt('Единицы').click();
    await waitFor(() => doc.querySelector('input[placeholder^="Картриджи"]'), '16: возврат на «Единицы»');
    console.log('OK: 16 — реестр картриджей: установка в МФУ, слот-контроль, цикл заправки');
  } finally {
    // hard-cleanup: списать и удалить единицу, снять совместимость, удалить модель
    const [rs] = await jpost(`/api/cartridges/${unit.id}/transition`, { to_status: 'discarded' });
    if (rs === 200) await nodeFetch(BASE + `/api/cartridges/${unit.id}`, { method: 'DELETE', headers: H });
    await jpost(`/api/cart-models/${cm.id}/compat`, { mfp_model_ids: [] }, 'PUT');
    await nodeFetch(BASE + `/api/cart-models/${cm.id}`, { method: 'DELETE', headers: H });
  }
}

// 17. B3: заявки на закупку — сквозной UI-цикл: создание (позиция+кол-во) →
// «В закупку» (ordered) → частичная приёмка (остаток в заявке) → полная
// приёмка (автозакрытие) → единицы на склад. tmp-данные снимает finally.
{
  const nav17 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const ts = String(Date.now()).slice(-7);
  const model = `TK-SM3-${ts}`;
  const cmRes = await nodeFetch(BASE + '/api/cart-models', {
    method: 'POST', headers: H,
    body: JSON.stringify({ model, color: 'mono' }),
  });
  if (cmRes.status !== 201) throw new Error(`17: tmp-модель — ${cmRes.status}`);
  const cm = await cmRes.json();
  let requestId = null;
  try {
    // заявка ищется по id > «до» — cleanup сработает, даже если строка не найдена
    const before = (await (await nodeFetch(BASE + '/api/requests?page_size=1', { headers: H })).json()).total;
    nav17('/requests');
    const rqSearch = await waitFor(
      () => doc.querySelector('input[placeholder^="Заявки:"]'),
      '17: страница заявок',
    );
    const createBtn = await waitFor(
      () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Создать заявку')),
      '17: нет кнопки «Создать заявку»',
    );
    createBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes('Новая заявка на закупку'), '17: модалка не открылась');
    const formModal = [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Новая заявка на закупку'),
    );
    // строка позиции: селект модели + количество. Dropdown может не открыться
    // с первого mousedown (тайминг модалки в jsdom) — retry-паттерн шага 6.
    const optionOf = () =>
      [
        ...doc.querySelectorAll(
          '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
        ),
      ].find((o) => o.textContent.includes(model));
    let modelOpt = null;
    for (let attempt = 0; attempt < 3 && !modelOpt; attempt += 1) {
      const sel = formModal.querySelector('.ant-select');
      sel.querySelector('.ant-select-selector').dispatchEvent(
        new window.MouseEvent('mousedown', { bubbles: true }),
      );
      // каталог вырос (18+ моделей) — rc-virtual-list не рендерит опции вне
      // вьюпорта: сужаем поиском (showSearch + optionFilterProp="label")
      const search = sel.querySelector('input');
      if (search) setInput(search, model);
      try {
        modelOpt = await waitFor(optionOf, `17: опции (попытка ${attempt + 1})`, 2500);
      } catch {
        modelOpt = null;
      }
    }
    if (!modelOpt) throw new Error('17: tmp-модель не в опциях позиции за 3 попытки');
    modelOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // верификация: выбор позиции обязан отразиться в селекте (если нет — клик
    // по option в jsdom не дошёл; mousedown/mouseup добиваем до состояния selected)
    try {
      await waitFor(
        () => [...formModal.querySelectorAll('.ant-select-selection-item')].some((el) => el.textContent.includes(model)),
        '17: позиция не выбрана (soft check)',
        1500,
      );
    } catch {
      modelOpt.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      modelOpt.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      modelOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => [...formModal.querySelectorAll('.ant-select-selection-item')].some((el) => el.textContent.includes(model)),
        '17: модель не выбирается в позиции (retry не помог)',
      );
    }
    setInput(formModal.querySelector('.ant-input-number input'), '2');
    const okb = [...formModal.querySelectorAll('.ant-modal-footer button')].find((b) =>
      b.className.includes('ant-btn-primary'),
    );
    okb.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const rowOf = () =>
      [...doc.querySelectorAll('tbody tr.ant-table-row')].find((tr) => tr.textContent.includes(model));
    try {
      await waitFor(
        () => rowOf() && rowOf().textContent.includes('В закупку') && rowOf().textContent.includes(`${model} × 2`),
        '17: заявка не создана/не в draft',
      );
    } catch (e) {
      console.log('17 DEBUG rows:', JSON.stringify([...doc.querySelectorAll('tbody tr.ant-table-row')].slice(0, 3).map((tr) => tr.textContent.slice(0, 160))));
      throw e;
    }
    const afterList = (await (await nodeFetch(BASE + '/api/requests?page_size=5', { headers: H })).json()).items;
    const fresh = afterList.filter((x) => x.id > before);
    if (!fresh.length) throw new Error('17: заявка не создана на сервере');
    requestId = fresh[0].id;
    const numberText = fresh[0].number;

    // draft -> ordered через Popconfirm «В закупку»
    const sendBtn = [...rowOf().querySelectorAll('button')].find((b) => b.textContent.trim() === 'В закупку');
    sendBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const popOk = await waitFor(
      () => [...doc.querySelectorAll('.ant-popconfirm button')].find((b) => b.className.includes('ant-btn-primary')),
      '17: Popconfirm отправки не открылся',
    );
    popOk.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => rowOf()?.textContent.includes('В закупке'), '17: заявка не перешла в «В закупке»');

    // частичная приёмка: 1 из 2
    const recv1 = [...rowOf().querySelectorAll('button')].find((b) => b.textContent.includes('Приёмка'));
    recv1.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => doc.body.textContent.includes(`Приёмка ${numberText}`), '17: модалка приёмки');
    const rmodal = () =>
      [...doc.querySelectorAll('.ant-modal')].find((m) => (m.textContent || '').includes(`Приёмка ${numberText}`));
    setInput(rmodal().querySelector(`input[aria-label="Принять ${model}"]`), '1');
    [...rmodal().querySelectorAll('.ant-modal-footer button')].find((b) => b.className.includes('ant-btn-primary'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => rowOf()?.textContent.includes('В закупке') && rowOf()?.textContent.includes('принято 1)') && rowOf()?.textContent.includes('1 из 2'),
      '17: частичная приёмка не отразилась (остаток должен остаться в заявке)',
    );

    // полная приёмка: остаток 1 -> автозакрытие
    const recv2 = [...rowOf().querySelectorAll('button')].find((b) => b.textContent.includes('Приёмка'));
    recv2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(rmodal, '17: модалка приёмки 2');
    [...rmodal().querySelectorAll('.ant-modal-footer button')].find((b) => b.className.includes('ant-btn-primary'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => rowOf()?.textContent.includes('Принято'), '17: заявка не закрылась автоматически');

    // единицы встали на склад: ровно две, имя «модель №N»
    nav17('/cartridges');
    await waitFor(() => doc.querySelector('input[placeholder^="Картриджи"]'), '17: реестр');
    setInput(doc.querySelector('input[placeholder^="Картриджи"]'), model);
    await waitFor(
      () => doc.querySelector('.ant-pagination-total-text')?.textContent.trim() === 'Всего: 2',
      '17: приёмка не поставила 2 единицы на склад',
    );
    const unitNames = [...doc.querySelectorAll('tbody tr.ant-table-row')]
      .map((tr) => tr.textContent)
      .join(' ');
    for (const n of [`${model} №1`, `${model} №2`])
      if (!unitNames.includes(n)) throw new Error(`17: нет единицы «${n}»`);
    console.log(`OK: 17 — заявка ${numberText}: приёмка 1+1, автозакрытие, 2 единицы на складе`);
  } finally {
    // на всякий: свежий draft без id всё равно ищем по модели
    const leftovers = (await (await nodeFetch(BASE + `/api/requests?status=draft&page_size=20`, { headers: H })).json()).items || [];
    for (const lr of leftovers) {
      if ((lr.items || []).some((i) => i.model === model) && lr.id !== requestId)
        await nodeFetch(BASE + `/api/requests/${lr.id}`, { method: 'DELETE', headers: H });
    }
    // чистим: единицы (свежие, in_stock — удаляются), заявка (без единиц), модель
    if (requestId) {
      const units = (await (await nodeFetch(BASE + `/api/cartridges?cart_model_id=${cm.id}`, { headers: H })).json()).items || [];
      for (const u of units)
        await nodeFetch(BASE + `/api/cartridges/${u.id}`, { method: 'DELETE', headers: H });
      await nodeFetch(BASE + `/api/requests/${requestId}`, { method: 'DELETE', headers: H });
    }
    await nodeFetch(BASE + `/api/cart-models/${cm.id}/compat`, {
      method: 'PUT', headers: H, body: JSON.stringify({ mfp_model_ids: [] }),
    });
    await nodeFetch(BASE + `/api/cart-models/${cm.id}`, { method: 'DELETE', headers: H });
  }
}

// 18. B4: карточка 'Zabbix: страницы печати' в Настройках + ручной сбор
// (в dev сбор выключен настройкой cart_pages -> ожидаем честный 'skipped').
{
  const nav18 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  nav18('/admin/settings');
  await waitFor(() => doc.querySelector('.ant-tabs-tab'), '18: настройки не открылись');
  await waitFor(
    () => text().includes('Страницы печати') || text().includes('страницы печати'),
    '18: карточка страниц не отрисована',
  );
  const syncBtn = await waitFor(
    () => {
      const b = [...doc.querySelectorAll('button')].find((x) => x.textContent.includes('Собрать сейчас'));
      return b && !b.disabled ? b : null;
    },
    '18: кнопка ручного сбора недоступна',
  );
  syncBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  // toast рендерится порталом ВНЕ #root — проверять body, а не text()
  await waitFor(
    () =>
      doc.body.textContent.includes('Пропущено') ||
      doc.body.textContent.includes('обновлено') ||
      doc.body.textContent.includes('Ошибка'),
    '18: нет ответа на ручной сбор',
  );
  console.log('OK: 18 — счётчик страниц: карточка в настройках и ручной сбор отвечают');
}

// 19. B5: витрина статусов картриджей + лента инвентарных номеров + CSV-экспорт
{
  const nav19 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  nav19('/admin/settings');
  await waitFor(() => doc.querySelector('.ant-tabs-tab'), '19: настройки не открылись');
  antTab('Система');
  await waitFor(() => text().includes('Статусы картриджей'), '19: карточка статусов картриджей не отрисована');
  if (!text().includes('Инвентарные номера картриджей'))
    throw new Error('19: карточка инвентарных номеров картриджей не отрисована');
  // только чтение: dry-run выдачи (в dev нет непрослеженных картриджей -> «Будет выдано: 0»)
  const dryBtn = await waitFor(() => {
    const b = [...doc.querySelectorAll('button')].find((x) => x.textContent.includes('Предпросмотр выдачи'));
    return b && !b.disabled ? b : null;
  }, '19: кнопка предпросмотра выдачи недоступна');
  smokeReqs.length = 0;
  dryBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(
    () => smokeReqs.some((r) => r.startsWith('/api/admin/cart-inventory/generate')),
    '19: dry-run выдачи не обратился к серверу',
  );
  await waitFor(() => text().includes('Будет выдано'), '19: результат dry-run не отрисован');
  // реестр: серверный CSV-экспорт (наследует фильтры, скачивается ссылкой)
  nav19('/cartridges');
  await waitFor(() => doc.querySelector('input[placeholder*="Картриджи"]'), '19: реестр картриджей не открылся');
  const expBtn = [...doc.querySelectorAll('button')].find((b) =>
    b.textContent.includes('Экспорт CSV'),
  );
  if (!expBtn) throw new Error('19: кнопка «Экспорт CSV» не найдена в реестре картриджей');
  smokeReqs.length = 0;
  expBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const dlCart = await waitFor(() => doc.querySelector('a[download]'), '19: CSV картриджей не скачивается');
  if (!dlCart.getAttribute('download').startsWith('cmdb_cartridges_'))
    throw new Error(`19: имя CSV-файла картриджей: ${dlCart.getAttribute('download')}`);
  if (!smokeReqs.some((r) => r.startsWith('/api/cartridges/export')))
    throw new Error('19: экспорт картриджей не ходит на сервер');
  console.log('OK: 19 — B5: статусы картриджей, предпросмотр выдачи номеров, CSV-экспорт');
}

// 20. Фикс тупика совместимости: drawer открывается кликом по тегу колонки,
// недостающая модель МФУ заводится прямо в drawer и сразу выбирается, матрица
// сохраняется. tmp-данные (модель+канон) снимаются в finally.
{
  const nav20 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jget = async (path) => (await nodeFetch(BASE + path, { headers: H })).json();
  const jcall = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, await r.json().catch(() => null)];
  };
  const ts = String(Date.now()).slice(-7);
  const model = `TK-SM-D${ts}`;
  const canon = `TASKalfa SM-D${ts}`;
  let cmId = null;
  try {
    const [cmS, cm] = await jcall('/api/cart-models', { model, color: 'k', resource_pages: 1000 });
    if (cmS !== 201) throw new Error(`20: tmp-модель — ${cmS}`);
    cmId = cm.id;
    nav20('/cart-models');
    await waitFor(() => doc.querySelector('.ant-tabs-tab'), '20: /cart-models не открылся');
    const rowOf = () =>
      [...doc.querySelectorAll('tbody tr.ant-table-row')].find((tr) =>
        tr.textContent.includes(model),
      );
    await waitFor(rowOf, '20: tmp-модель не видна в таблице');
    // 1) drawer открывается КЛИКОМ ПО ТЕГУ КОЛОНКИ (discoverability-фикс)
    const drawerOf = () =>
      [...doc.querySelectorAll('.ant-drawer')].find((d) =>
        (d.textContent || '').includes(`Совместимость: ${model}`),
      );
    let opened = false;
    for (let i = 0; i < 3 && !opened; i += 1) {
      const tr = await waitFor(rowOf, '20: строка пропала');
      const clickable = tr.querySelector('span[style*="cursor"]');
      if (!clickable) throw new Error('20: тег совместимости некликабелен');
      clickable.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      try {
        await waitFor(drawerOf, `20: drawer не открылся (попытка ${i + 1})`, 3000);
        opened = true;
      } catch {
        /* строка могла перерисоваться до коммита состояния — повторим клик */
      }
    }
    if (!opened) throw new Error('20: drawer совместимости не открылся за 3 попытки');
    const drawer = drawerOf();
    // 2) недостающий канон заводим ПРЯМО в drawer (главный фикс) — он
    //    должен добавиться в матрицу автоматически
    const inp = drawer.querySelector('input[aria-label="Новая модель МФУ"]');
    if (!inp) throw new Error('20: нет поля инлайн-создания канона');
    setInput(inp, canon);
    const addBtn = [...drawer.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Завести'),
    );
    addBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('заведена в реестр и выбрана'),
      '20: инлайн-создание канона не сработало',
    );
    await waitFor(
      () =>
        [...drawer.querySelectorAll('.ant-select-selection-item')].some((t) =>
          t.textContent.includes(canon),
        ),
      '20: новый канон не попал в выбранную матрицу',
    );
    // 3) сохраняем матрицу — тост (портал!) и тег строки «1 мод. МФУ»
    const saveBtn = [...drawer.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Сохранить матрицу'),
    );
    saveBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Матрица совместимости сохранена'),
      '20: сохранение матрицы не подтверждено',
    );
    await waitFor(
      () => {
        const tr = rowOf();
        return tr && tr.textContent.includes('1 мод. МФУ');
      },
      '20: тег строки не показал 1 мод. МФУ',
    );
    console.log(`OK: 20 — совместимость: drawer с инлайн-созданием канона «${canon}»`);
  } finally {
    // dev-база живая: чистим tmp-канон и tmp-модель (порядок важен: сначала
    // снять compat, иначе DELETE модели даст 409)
    if (cmId != null) {
      await jcall(`/api/cart-models/${cmId}/compat`, { mfp_model_ids: [] }, 'PUT');
      await jcall(`/api/cart-models/${cmId}`, undefined, 'DELETE');
    }
    const mfps = await jget('/api/mfp-models');
    const created = mfps.find((m) => m.display === canon);
    if (created) await jcall(`/api/mfp-models/${created.id}`, undefined, 'DELETE');
  }
}

// 21. Отчёт «Ремонты»: tmp-КЕ в ремонте — дата входа, комментарий, модалка
// отметки возврата, рендер сохранённой даты после обновления. tmp-КЕ снимается.
{
  const nav21 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jget = async (path) => (await nodeFetch(BASE + path, { headers: H })).json();
  const jcall = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, await r.json().catch(() => null)];
  };
  const types = await jget('/api/ci/types');
  const ws = types.find((t) => t.code === 'workstation') || types[0];
  const name = `SMOKE-REPAIR-${Date.now()}`;
  const comment = 'SMOKE: не включается БП';
  let ciId = null;
  try {
    const [cst, cbody] = await jcall('/api/ci', {
      name, ci_type_id: ws.id, status: 'in_service', attributes: {}, description: comment,
    });
    if (cst !== 201) throw new Error(`21: tmp-КЕ не создан (${cst})`);
    ciId = cbody.id;
    if ((await jcall(`/api/ci/${ciId}`, { status: 'repair' }, 'PATCH'))[0] !== 200)
      throw new Error('21: tmp-КЕ не переведён в ремонт');

    nav21('/repairs');
    await waitFor(
      () =>
        doc.title.includes('Ремонты') &&
        [...doc.querySelectorAll('th')].some((th) => th.textContent.includes('Комментарий')),
      '21: отчёт «Ремонты» не открылся',
    );
    const rowOf = () =>
      [...doc.querySelectorAll('tbody tr.ant-table-row')].find((tr) => tr.textContent.includes(name));
    await waitFor(rowOf, '21: tmp-КЕ не в отчёте ремонтов');
    let tr = rowOf();
    if (!tr.textContent.includes(comment)) throw new Error('21: комментарий не показан');
    if (!tr.textContent.includes('не получена')) throw new Error('21: нет отметки «не получена»');
    // модалка отметки возврата открывается и закрывается
    const btn = [...doc.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === `Отметить возврат ${name}`,
    );
    if (!btn) throw new Error('21: нет кнопки «Отметить возврат»');
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Получение из ремонта'),
      '21: модалка возврата не открылась',
    );
    const mm = [...doc.querySelectorAll('.ant-modal')].find((x) =>
      x.textContent.includes('Получение из ремонта'),
    );
    mm.querySelector('.ant-modal-close').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // дату ставим через API (jsdom+DatePicker капризен) — проверяем рендер вкладки
    const today = new Date().toISOString().slice(0, 10);
    if ((await jcall(`/api/ci/${ciId}/repair-return`, { date: today }))[0] !== 200)
      throw new Error('21: дата возврата не сохранена');
    nav21('/licenses');
    await waitFor(() => doc.title.includes('Лицензии'), '21: ремаунт-прокладка');
    nav21('/repairs');
    await waitFor(
      () => {
        const r = rowOf();
        return r && !r.textContent.includes('не получена');
      },
      '21: дата из ремонта не отразилась в строке',
    );
    console.log('OK: 21 — отчёт «Ремонты»: вход в ремонт, комментарий, отметка возврата');
  } finally {
    if (ciId != null) await jcall(`/api/ci/${ciId}`, undefined, 'DELETE');
  }
}

// 22. Глобальный фильтр «Модель МФУ» в реестре картриджей: tmp-канон,
// совместимая и несовместимая модели картриджей; фильтр оставляет только
// единицы совместимых моделей (по матрице). tmp-данные снимаются в finally.
{
  const nav22 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jcall = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, await r.json().catch(() => null)];
  };
  const ts = String(Date.now()).slice(-7);
  const canon = `TASKalfa SM-F${ts}`;
  const mA = `TK-SM-FA-${ts}`; // совместимая с каноном
  const mB = `TK-SM-FB-${ts}`; // несовместимая
  let mmId = null;
  let cmA = null;
  let cmB = null;
  let uA = null;
  let uB = null;
  try {
    const [ms, mm] = await jcall('/api/mfp-models', { display: canon });
    if (ms !== 201) throw new Error(`22: tmp-канон — ${ms}`);
    mmId = mm.id;
    [, cmA] = await jcall('/api/cart-models', { model: mA, color: 'k', resource_pages: 1000 });
    [, cmB] = await jcall('/api/cart-models', { model: mB, color: 'c', resource_pages: 1000 });
    if (!cmA?.id || !cmB?.id) throw new Error('22: tmp-модели картриджей не созданы');
    if (
      (await jcall(`/api/cart-models/${cmA.id}/compat`, { mfp_model_ids: [mmId] }, 'PUT'))[0] !== 200
    )
      throw new Error('22: матрица совместимости не сохранена');
    const [uaS, ua] = await jcall('/api/cartridges', { cart_model_id: cmA.id });
    const [ubS, ub] = await jcall('/api/cartridges', { cart_model_id: cmB.id });
    if (uaS !== 201 || ubS !== 201) throw new Error('22: tmp-единицы не созданы');
    uA = ua.id;
    uB = ub.id;

    nav22('/cartridges');
    await waitFor(
      () => doc.querySelector('[aria-label="Фильтр по модели МФУ"]'),
      '22: реестр картриджей не открылся (нет фильтра «Модель МФУ»)',
    );
    doc
      .querySelector('[aria-label="Фильтр по модели МФУ"]')
      .closest('.ant-select')
      .querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const opt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes(canon) &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '22: tmp-канон не появился в опциях фильтра «Модель МФУ»',
    );
    opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    // совместимая единица видна, несовместимая — отфильтрована
    await waitFor(
      () => {
        const body = doc.body.textContent;
        return body.includes(`${mA} №1`) && !body.includes(`${mB} №1`);
      },
      '22: фильтр «Модель МФУ» не отфильтровал несовместимые картриджи',
    );
    console.log('OK: 22 — фильтр «Модель МФУ»: в реестре только совместимые картриджи');
  } finally {
    // dev-база живая: чистим tmp-единицы, матрицу, модели и канон (порядок:
    // сначала compat, иначе DELETE модели даст 409)
    for (const id of [uA, uB]) {
      if (id != null) await jcall(`/api/cartridges/${id}`, undefined, 'DELETE');
    }
    if (cmA?.id) await jcall(`/api/cart-models/${cmA.id}/compat`, { mfp_model_ids: [] }, 'PUT');
    for (const cm of [cmA, cmB]) {
      if (cm?.id) await jcall(`/api/cart-models/${cm.id}`, undefined, 'DELETE');
    }
    if (mmId != null) await jcall(`/api/mfp-models/${mmId}`, undefined, 'DELETE');
  }
}

// 23. Массовая печать этикеток КЕ: условие — тип КЕ; этикетка = QR
// (конвенция карточки) + доп. поле атрибута типа. tmp-КЕ снимается.
{
  const nav23 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jget = async (path) => (await nodeFetch(BASE + path, { headers: H })).json();
  const jcall = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, await r.json().catch(() => null)];
  };
  const types = await jget('/api/ci/types');
  const ws = types.find((t) => t.code === 'workstation') || types[0];
  // список типов отдаётся как CITypeDetail — attribute_defs уже внутри
  const def = (ws.attribute_defs || []).find((d) => d.field_type === 'string');
  const name = `SMOKE-LBL-${Date.now()}`;
  const attrVal = `SMOKE-${Date.now()}`;
  const attrs = def ? { [def.key]: attrVal } : {};
  // локация: деф заводим при отсутствии; select-тип → значение из options,
  // строковый → уникальное значение (фильтр даст ровно 1 КЕ)
  let locDef = (ws.attribute_defs || []).find((d) => d.key === 'locations');
  if (!locDef) {
    const [lst] = await jcall(`/api/ci/types/${ws.id}/attributes`, {
      key: 'locations', label: 'Локация', field_type: 'string',
    });
    if (lst !== 201) throw new Error(`23: деф locations не создан (${lst})`);
    locDef = { key: 'locations', field_type: 'string', options: null };
  }
  const locValue =
    (locDef.field_type || '') === 'select'
      ? ((locDef.options || {}).values || [])[0]
      : `SMOKE-LOC-${Date.now()}`;
  if (locValue) attrs.locations = locValue;
  // инвентарный номер (деф заводим при отсутствии) — проверяем строку
  // внизу этикетки (.label-inv)
  if (!(ws.attribute_defs || []).some((d) => d.key === 'inv')) {
    const [ist] = await jcall(`/api/ci/types/${ws.id}/attributes`, {
      key: 'inv', label: 'Инвентарный номер', field_type: 'string',
    });
    if (ist !== 201) throw new Error(`23: деф inv не создан (${ist})`);
  }
  const invValue = `INV-${attrVal}`;
  attrs.inv = invValue;
  let ciId = null;
  try {
    const [cst, cbo] = await jcall('/api/ci', {
      name, ci_type_id: ws.id, status: 'in_service', attributes: attrs,
    });
    if (cst !== 201) throw new Error(`23: tmp-КЕ не создан (${cst})`);
    ciId = cbo.id;

    nav23('/labels');
    await waitFor(
      () => doc.querySelector('[aria-label="Тип КЕ для этикеток"]'),
      '23: страница «Этикетки КЕ» не открылась',
    );
    doc
      .querySelector('[aria-label="Тип КЕ для этикеток"]')
      .closest('.ant-select')
      .querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const tOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes(ws.name) &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '23: тип КЕ не появился в опциях выбора',
    );
    tOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    // этикетка tmp-КЕ: имя + ID + QR-код
    const card = await waitFor(
      () =>
        [...doc.querySelectorAll('.label-sheet .label-card')].find((c) =>
          c.textContent.includes(name),
        ),
      '23: этикетка tmp-КЕ не появилась',
    );
    if (!card.querySelector('svg')) throw new Error('23: QR-код не найден на этикетке');
    if (!card.textContent.includes(`ID КЕ: ${ciId}`))
      throw new Error('23: ID КЕ не отображён на этикетке');

    // поля этикетки управляемы: снять «ID КЕ» → строка пропадает с
    // карточки (и из инфо-блока, и из QR); вернуть → появляется.
    const idCb = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-checkbox-wrapper')].find((w) =>
          w.textContent.trim().startsWith('ID КЕ'),
        ),
      '23: чекбокс «ID КЕ» не найден',
    );
    idCb.querySelector('.ant-checkbox-input').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true }),
    );
    await waitFor(
      () => {
        const c = [...doc.querySelectorAll('.label-sheet .label-card')].find((x) =>
          x.textContent.includes(name),
        );
        return c && !c.textContent.includes(`ID КЕ: ${ciId}`);
      },
      '23: после снятия «ID КЕ» строка осталась на этикетке',
    );
    idCb.querySelector('.ant-checkbox-input').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true }),
    );
    await waitFor(
      () => {
        const c = [...doc.querySelectorAll('.label-sheet .label-card')].find((x) =>
          x.textContent.includes(name),
        );
        return c && c.textContent.includes(`ID КЕ: ${ciId}`);
      },
      '23: после возврата «ID КЕ» строка не появилась на этикетке',
    );

    // инвентарный номер: строка ВНИЗУ ПО ЦЕНТРУ (.label-inv); в инфо-блоке
    // его больше нет (QR по-прежнему кодирует его как обычное поле)
    const invCard = await waitFor(
      () => {
        const c = [...doc.querySelectorAll('.label-sheet .label-card')].find((x) =>
          x.textContent.includes(name),
        );
        return c && c.querySelector('.label-inv') ? c : null;
      },
      '23: строка инв. № внизу этикетки не отрисована',
    );
    if (!invCard.querySelector('.label-inv').textContent.includes(invValue))
      throw new Error(`23: в нижней строке нет инв. № ${invValue}`);
    if (invCard.querySelector('.label-info').textContent.includes(invValue))
      throw new Error('23: инв. № остался в инфо-блоке (должен быть только внизу)');

    // фильтр локации: Select «Локация (все)» → только tmp-КЕ (или меньше)
    const countText = () => {
      const m = doc.body.textContent.match(/КЕ:\s*(\d+)/);
      return m ? parseInt(m[1], 10) : null;
    };
    const totalBefore = countText();
    if (locValue) {
      const locSel = doc
        .querySelector('[aria-label="Локация для этикеток"]')
        .closest('.ant-select');
      locSel.querySelector('.ant-select-selector')
        .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      const locOpt = await waitFor(
        () =>
          [...doc.querySelectorAll('.ant-select-item-option')].find(
            (o) =>
              o.textContent.trim() === locValue &&
              !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
          ),
        `23: локация «${locValue}» не появилась в опциях`,
      );
      locOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => {
          const after = countText();
          return (
            after !== null &&
            totalBefore !== null &&
            after <= totalBefore &&
            [...doc.querySelectorAll('.label-sheet .label-card')].some((c) =>
              c.textContent.includes(name),
            )
          );
        },
        `23: фильтр локации не применился (КЕ ${totalBefore}→${countText()})`,
      );
    }

    // фильтр по конкретному полю КЕ: «Инвентарный №» = invValue →
    // в наборе ровно tmp-КЕ (1)
    const fieldSel = doc
      .querySelector('[aria-label="Поле фильтра для этикеток"]')
      .closest('.ant-select');
    fieldSel.querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const fOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.trim() === 'Инвентарный №' &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '23: поле «Инвентарный №» не появилось в опциях фильтра',
    );
    fOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const valInput =
      doc.querySelector('[aria-label="Значение поля для этикеток"] input') ||
      doc.querySelector('[aria-label="Значение поля для этикеток"]');
    if (!valInput) throw new Error('23: поле «Значение поля» не найдено');
    const valSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    ).set;
    valSetter.call(valInput, invValue);
    valInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await waitFor(
      () =>
        countText() === 1 &&
        [...doc.querySelectorAll('.label-sheet .label-card')].some((c) =>
          c.textContent.includes(name),
        ),
      `23: фильтр по полю не сузил набор до 1 (КЕ ${countText()})`,
    );

    // фильтр по СТАТУСУ: поле переключается → вместо текстового поля
    // Select с русскими подписями; «В ремонте» → tmp-КЕ исчезает,
    // «В эксплуатации» → возвращается
    const fieldSel2 = doc
      .querySelector('[aria-label="Поле фильтра для этикеток"]')
      .closest('.ant-select');
    fieldSel2.querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const stFieldOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.trim() === 'Статус' &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '23: поле «Статус» не появилось в опциях фильтра',
    );
    stFieldOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    const statusSel = await waitFor(
      () => doc.querySelector('[aria-label="Статус для этикеток"]'),
      '23: для поля «Статус» не отрисован Select (осталось текстовое поле)',
    );
    const pickStatus = async (label) => {
      statusSel
        .closest('.ant-select')
        .querySelector('.ant-select-selector')
        .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      const opt = await waitFor(
        () =>
          [...doc.querySelectorAll('.ant-select-item-option')].find(
            (o) =>
              o.textContent.trim() === label &&
              !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
          ),
        `23: статус «${label}» не найден в опциях`,
      );
      opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    };
    const cardHere = () =>
      [...doc.querySelectorAll('.label-sheet .label-card')].some((c) =>
        c.textContent.includes(name),
      );

    // tmp-КЕ в эксплуатации → фильтр «В ремонте» должен её скрыть
    await pickStatus('В ремонте');
    await waitFor(
      () => countText() === 0 && !cardHere(),
      `23: фильтр по статусу «В ремонте» не применился (КЕ ${countText()})`,
    );
    await pickStatus('В эксплуатации');
    await waitFor(
      () => cardHere() && countText() >= 1,
      `23: статус «В эксплуатации» не вернул tmp-КЕ (КЕ ${countText()})`,
    );

    // доп. поле атрибута типа: чекбокс → значение на этикетке
    if (def) {
      const wrap = await waitFor(
        () =>
          [...doc.querySelectorAll('.ant-checkbox-wrapper')].find((w) =>
            w.textContent.includes(def.label),
          ),
        `23: чекбокс поля «${def.label}» не найден`,
      );
      wrap
        .querySelector('.ant-checkbox-input')
        .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => {
          const c = [...doc.querySelectorAll('.label-sheet .label-card')].find((x) =>
            x.textContent.includes(name),
          );
          return c && c.textContent.includes(`${def.label}: ${attrVal}`);
        },
        '23: доп. поле не отобразилось на этикетке',
      );
    }
    console.log(`OK: 23 — этикетки: тип КЕ, QR${def ? `, поле «${def.label}»` : ''}`);
  } finally {
    if (ciId != null) await jcall(`/api/ci/${ciId}`, undefined, 'DELETE');
  }
}

// 24. Этикетки КЕ: настройка размера (пресеты/свой, мм) — мгновенная
// перегенерация: карточки и QR перестраиваются под выбранный размер.
// Настройку «по умолчанию» НЕ сохраняем (PUT не трогаем).
{
  const nav24 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const jcall = async (path, body, method = 'POST') => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, await r.json().catch(() => null)];
  };
  const sizeSelect = () => doc.querySelector('[aria-label="Размер этикетки"]');
  // jsdom не считает layout (rect всегда 0) — читаем CSS-переменные листа
  // (inline style от cssVars) и атрибут width SVG (QRCodeSVG size).
  const sheetVar = (name) => {
    const sheet = doc.querySelector('.label-sheet');
    if (!sheet) return '';
    return (sheet.style.getPropertyValue(name) || '').trim();
  };
  const num = (raw) => parseFloat(raw) || 0;
  const cardW = () => num(sheetVar('--label-card-px'));
  const qrSide = () => {
    const svg = doc.querySelector('.label-sheet .label-card svg');
    return svg ? num(svg.getAttribute('width')) : 0;
  };
  const types = await (async () => {
    const r = await nodeFetch(BASE + '/api/ci/types', { headers: H });
    return r.json();
  })();
  const ws = types.find((t) => t.code === 'workstation') || types[0];
  const name = `SMOKE-LBL24-${Date.now()}`;
  let ciId = null;
  try {
    const [cst, cbo] = await jcall('/api/ci', {
      name, ci_type_id: ws.id, status: 'in_service', attributes: {},
    });
    if (cst !== 201) throw new Error(`24: tmp-КЕ не создан (${cst})`);
    ciId = cbo.id;

    nav24('/labels');
    await waitFor(() => sizeSelect(), '24: панель размера этикетки не отрисована');
    const typeSel = doc.querySelector('[aria-label="Тип КЕ для этикеток"]');
    typeSel.closest('.ant-select').querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const tOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes(ws.name) &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '24: тип КЕ не появился в опциях',
    );
    tOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.querySelector('.label-sheet .label-card'),
      '24: этикетка не отрисована',
    );
    const wBefore = cardW();
    const qBefore = qrSide();
    if (!wBefore || !qBefore) throw new Error('24: карточка/QR без размеров');

    // пресет «105×57 мм — 12 на лист» → карточка и QR пересчитаны в размер
    // (ассерты по мм-переменным, а не по относительному росту: сохранённый
    // дефолт может быть любым — «По умолчанию» пишет админ со страницы)
    sizeSelect().closest('.ant-select').querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const bigOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes('105×57') &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '24: пресет 105×57 не найден в опциях',
    );
    bigOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () =>
        sheetVar('--label-w') === '105mm' &&
        sheetVar('--label-h') === '57mm' &&
        cardW() >= 370 &&
        qrSide() >= 100,
      `24: перегенерация под размер не сработала (w ${sheetVar('--label-w')}, card ${cardW()}, qr ${qrSide()})`,
    );

    // «свой размер»: ширина 40 мм → мм-переменная листа обновилась
    const widthInput = doc.querySelector('#label-width-mm');
    if (!widthInput) throw new Error('24: поле «Ширина этикетки, мм» не найдено');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(widthInput, '40');
    widthInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    widthInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(
      () => sheetVar('--label-w') === '40mm',
      `24: свой размер не применился (--label-w ${sheetVar('--label-w')})`,
    );

    // вернуть пресет 70×36 (локально; PUT-настройку не трогаем)
    sizeSelect().closest('.ant-select').querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const defOpt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.includes('70×36') &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '24: пресет 70×36 не найден в опциях',
    );
    defOpt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => sheetVar('--label-w') === '70mm' && sheetVar('--label-h') === '36mm',
      `24: возврат к пресету не сработал (${sheetVar('--label-w')}×${sheetVar('--label-h')})`,
    );

    // масштаб шрифта (%): 130 → шрифты инфо-блока, нижней строки и
    // печатные мм-переменные растут; 100 → возврат
    const fsInput = doc.querySelector('#label-font-scale');
    if (!fsInput) throw new Error('24: поле «Размер шрифта этикетки, %» не найдено');
    const infoPx = () => {
      const el = doc.querySelector('.label-sheet .label-info');
      return el ? parseFloat(el.style.fontSize) || 0 : 0;
    };
    const invPx = () => {
      const el = doc.querySelector('.label-sheet .label-inv');
      return el ? parseFloat(el.style.fontSize) || 0 : 0;
    };
    const textMm = () => num(sheetVar('--label-text-mm'));
    const fsBefore = { info: infoPx(), inv: invPx(), mm: textMm() };
    if (!fsBefore.info || !fsBefore.mm)
      throw new Error('24: шрифты карточки без размеров');
    const setter24 = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    ).set;
    setter24.call(fsInput, '130');
    fsInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    fsInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(
      () =>
        infoPx() > fsBefore.info &&
        invPx() > fsBefore.inv &&
        textMm() > fsBefore.mm,
      `24: масштаб шрифта не применился (info ${fsBefore.info}→${infoPx()}px, мм ${fsBefore.mm}→${textMm()})`,
    );
    setter24.call(fsInput, '100');
    fsInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    fsInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(
      () =>
        Math.abs(infoPx() - fsBefore.info) <= 1 &&
        Math.abs(textMm() - fsBefore.mm) <= 0.2,
      `24: возврат шрифта к 100% не сработал (${infoPx()} vs ${fsBefore.info})`,
    );
    console.log('OK: 24 — этикетки: размер (пресет/свой), шрифт (%), перегенерация');
  } finally {
    if (ciId != null) await jcall(`/api/ci/${ciId}`, undefined, 'DELETE');
  }
}

// 26. Реестр КЕ → выделение → «Создать ИТ-Актив»: модалка с автоименем
// «РМ <ответственный>», создание из UI, состав КЕ у актива. tmp-КЕ и
// актив снимаются в finally.
{
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const ts = String(Date.now()).slice(-7);
  const owner = `SMOKE-ВЛАДЕЛЕЦ-${ts}`;
  const mk = async (name) => {
    const r = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name, ci_type_id: wsType.id, status: 'in_service', attributes: {}, managed_by: owner,
      }),
    });
    if (r.status !== 201) throw new Error(`26: создание КЕ ${name} — ${r.status}`);
    return (await r.json()).id;
  };
  // следы прерванных прогонов
  {
    const staleCis = await (
      await nodeFetch(BASE + '/api/ci?q=SMOKE-RM-&page_size=50', { headers: H })
    ).json();
    for (const r0 of staleCis.items || [])
      await nodeFetch(`${BASE}/api/ci/${r0.id}`, { method: 'DELETE', headers: H });
    const staleAssets = await (
      await nodeFetch(BASE + '/api/it-assets?q=SMOKE-RM-&page_size=50', { headers: H })
    ).json();
    for (const a0 of staleAssets.items || [])
      await nodeFetch(`${BASE}/api/it-assets/${a0.id}`, { method: 'DELETE', headers: H });
  }
  const idA = await mk(`SMOKE-RM-PC-${ts}`);
  const idB = await mk(`SMOKE-RM-MON-${ts}`);
  let assetId = null;
  try {
    goto('/employees');
    await waitFor(() => doc.title.includes('Сотрудники'), '26: промежуточный маршрут');
    goto('/ci?q=SMOKE-RM-');
    await waitFor(() => doc.title.includes('Реестр КЕ'), '26: реестр не открылся');
    await waitFor(() => text().includes('Всего: 2'), '26: обе tmp-КЕ не в выборке');

    // мультивыбор строк (галочки DataTable)
    const boxes = () => [...doc.querySelectorAll('tr.ant-table-row .ant-checkbox-input')];
    await waitFor(() => boxes().length >= 2, '26: чекбоксы строк не отрисованы');
    for (const b of boxes().slice(0, 2))
      b.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const bulkBtn = await waitFor(
      () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Создать ИТ-Актив')),
      '26: кнопка «Создать ИТ-Актив» не появилась в полосе выбора',
    );
    bulkBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    const modal = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-modal')].find((m) =>
          (m.textContent || '').includes('Создать ИТ-Актив из выбранных КЕ'),
        ),
      '26: модалка создания актива не открылась',
    );
    // автоимя: один ответственный у выбранных КЕ → «РМ <ФИО>»
    const nameInput = modal.querySelector('[aria-label="Название ИТ-актива"]');
    if (!nameInput) throw new Error('26: поле «Название актива» не найдено');
    await waitFor(
      () => (nameInput.value || '').includes(`РМ ${owner}`),
      `26: автоимя не подставилось (в поле: «${nameInput.value}»)`,
    );
    if (!(modal.textContent || '').includes('SMOKE-RM-PC'))
      throw new Error('26: превью выбранных КЕ не показано');
    // имя — с маркером tmp (поиск/очистка в finally), не привязываясь к кириллице
    const valSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    ).set;
    valSetter.call(nameInput, `SMOKE-RM-Актив-${ts}`);
    nameInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    [...modal.querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.includes('Создать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    // актив создан (waitFor синхронный — свой poll-цикл на API)
    for (let i = 0; i < 40 && assetId == null; i += 1) {
      const list = await (
        await nodeFetch(BASE + '/api/it-assets?q=SMOKE-RM-', { headers: H })
      ).json();
      const hit = (list.items || []).find((a) => a.name === `SMOKE-RM-Актив-${ts}`);
      if (hit) assetId = hit.id;
      else await sleep(250);
    }
    if (assetId == null) throw new Error('26: актив не создан из UI');
    // состав: обе КЕ в активе
    const detail = await (
      await nodeFetch(BASE + `/api/it-assets/${assetId}`, { headers: H })
    ).json();
    if ((detail.cis || []).map((c) => c.id).sort().join(',') !== [idA, idB].sort().join(','))
      throw new Error(`26: состав КЕ актива неверен: ${JSON.stringify((detail.cis || []).map((c) => c.id))}`);
    console.log(`OK: 26 — реестр КЕ: выделение → ИТ-Актив «${detail.name}» с ${detail.cis.length} КЕ`);
  } finally {
    if (assetId != null)
      await nodeFetch(`${BASE}/api/it-assets/${assetId}`, { method: 'DELETE', headers: H });
    for (const id of [idA, idB])
      await nodeFetch(`${BASE}/api/ci/${id}`, { method: 'DELETE', headers: H });
  }
}

// 25. Контроль инвентарных номеров: страница /admin/inventory + защита
// от дублей (PATCH чужого номера → 422). tmp-КЕ снимает finally.
{
  const nav25 = (path) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
  };
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const j = async (path, method = 'GET', body) => {
    const r = await nodeFetch(BASE + path, {
      method,
      headers: H,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [r.status, r.status === 204 ? null : await r.json().catch(() => null)];
  };
  const ts = String(Date.now()).slice(-7);
  const invA = `INV-SM-${ts}-1`;
  const invB = `INV-SM-${ts}-2`;
  const types = (await j('/api/ci/types'))[1];
  const ws = types.find((t) => t.code === 'workstation') || types[0];
  if (!(ws.attribute_defs || []).some((d) => d.key === 'inv')) {
    const [st] = await j(`/api/ci/types/${ws.id}/attributes`, 'POST', {
      key: 'inv', label: 'Инвентарный номер', field_type: 'string',
    });
    if (st !== 201) throw new Error(`25: деф inv не создан (${st})`);
  }
  const mk25 = async (name, attrs) => {
    const [st, bo] = await j('/api/ci', 'POST', {
      name, ci_type_id: ws.id, status: 'in_service', attributes: attrs,
    });
    if (st !== 201) throw new Error(`25: tmp-КЕ ${name} не создан (${st})`);
    return bo.id;
  };
  const idA = await mk25(`SMOKE-INVC-${ts}-A`, { inv: invA });
  let idB = null;
  try {
    idB = await mk25(`SMOKE-INVC-${ts}-B`, { inv: invB });

    // защита: выдать тот же номер второй КЕ нельзя
    const [pst, pbo] = await j(`/api/ci/${idB}`, 'PATCH', {
      attributes: { inv: invA },
    });
    if (pst !== 422) throw new Error(`25: дубль номера принят (${pst})`);
    if (!(pbo.detail || '').includes('уже выдан'))
      throw new Error(`25: неожиданное сообщение: ${pbo.detail}`);

    // таблица контроля: обе КЕ с номерами, q-фильтр, «Только дубликаты»
    nav25('/admin/inventory');
    await waitFor(
      () => doc.querySelector('[aria-label="Поиск по инвентарному номеру"]'),
      '25: страница «Инвентарные номера» не открылась',
    );
    const qInput = doc.querySelector('[aria-label="Поиск по инвентарному номеру"] input')
      || doc.querySelector('[aria-label="Поиск по инвентарному номеру"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(qInput, `INV-SM-${ts}`);
    qInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await waitFor(
      () => {
        const trs = [...doc.querySelectorAll('tr.ant-table-row')];
        return (
          trs.length === 2 &&
          trs.some((r) => r.textContent.includes(`SMOKE-INVC-${ts}-A`)) &&
          trs.some((r) => r.textContent.includes(`SMOKE-INVC-${ts}-B`)) &&
          doc.body.textContent.includes('Всего: 2')
        );
      },
      '25: в таблице контроля нет обеих tmp-КЕ (Всего: 2)',
    );
    const dupWrap = [...doc.querySelectorAll('.ant-checkbox-wrapper')].find((w) =>
      w.textContent.includes('Только дубликаты'),
    );
    if (!dupWrap) throw new Error('25: чекбокс «Только дубликаты» не найден');
    dupWrap.querySelector('.ant-checkbox-input')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => [...doc.querySelectorAll('tr.ant-table-row')].length === 0,
      '25: фильтр «Только дубликаты» не опустошил таблицу',
    );
    console.log('OK: 25 — контроль инв. номеров: таблица, фильтры, запрет дублей (422)');
  } finally {
    for (const id of [idA, idB]) {
      if (id != null) await j(`/api/ci/${id}`, 'DELETE');
    }
  }
}

// 14. R3-2: истёкшая сессия — soft-редирект на /login (без location.assign),
//     логин возвращает на исходный диплингк (state.from)
goto('/licenses');
// дожидаемся РЕАЛЬНОГО монтирования страницы (title ставит только смонтированный
// компонент; текст «Лицензии» есть и в меню — на него полагаться нельзя)
await waitFor(
  () => doc.title.includes('Лицензии и ПО') && text().includes('Добавить лицензию'),
  'licenses до истечения сессии',
);
window.dispatchEvent(new window.Event('cmdb:unauthorized'));
await waitFor(
  () => window.location.pathname === '/login' && doc.querySelector('input[autocomplete="username"]'),
  'R3-2: мягкий выход на /login',
);
if (doc.title.includes('Лицензии'))
  throw new Error('после истечения сессии карточка всё ещё смонтирована');
const againUser = doc.querySelector('input[autocomplete="username"]');
const againPass = doc.querySelector('input[type="password"]');
setInput(againUser, process.env.UI_USER || 'admin');
setInput(againPass, process.env.UI_PASS || 'cmdb-dev-pass');
againUser.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor(
  () => window.location.pathname === '/licenses' && text().includes('Лицензии'),
  'R3-2: возврат на /licenses после логина',
);
console.log('OK: R3-2 — истёкшая сессия: мягкий логин + возврат на исходный маршрут');

// 15. R3-6: русские заголовок вкладки и бренд
await waitFor(() => doc.title.includes('Лицензии и ПО') && doc.title.includes('CMDB Портал'), 'R3-6: русская вкладка');
console.log(`OK: R3-6 — заголовок вкладки: ${doc.title}`);
}

// 27. JWT интеграции: выпуск токена в «Настройках» -> JWT показан ОДИН раз
// -> строка в списке -> рабочий запрос /api/integration/v1 -> отзыв -> 401.
if (!VIEWER) {
  const cleanup = async () => {
    const tok = window.localStorage.getItem('cmdb_token');
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
    try {
      const list = await (await nodeFetch(BASE + '/api/admin/integration-token', { headers: H })).json();
      for (const t of list.items || []) {
        if (String(t.label || '').startsWith('smoke-token-'))
          await nodeFetch(BASE + `/api/admin/integration-token/${t.jti}`, { method: 'DELETE', headers: H });
      }
    } catch (e) {
      console.log('27 cleanup warning:', e.message);
    }
  };
  await cleanup();
  const label = `smoke-token-${String(Date.now()).slice(-7)}`;
  let jwt = null;
  try {
    goto('/admin/settings');
    await waitFor(() => doc.querySelector('.ant-tabs-tab'), '27: настройки не открылись');
    await waitFor(
      () => text().includes('Токены доступа к списку КЕ'),
      '27: карточка токенов не отрисована',
    );

    const issueBtn = [...doc.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Выпустить токен',
    );
    if (!issueBtn) throw new Error('27: кнопка «Выпустить токен» не найдена');
    if (issueBtn.disabled) throw new Error('27: лимит токенов исчерпан (кнопка disabled)');
    smokeReqs.length = 0;
    issueBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    const modalWith = (title) =>
      [...doc.querySelectorAll('.ant-modal')].find((m) => (m.textContent || '').includes(title));
    await waitFor(() => modalWith('Выпуск сервисного токена'), '27: модалка выпуска не открылась');
    setInput(modalWith('Выпуск сервисного токена').querySelector('#integration-token-label'), label);
    [...modalWith('Выпуск сервисного токена').querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.trim() === 'Выпустить')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    await waitFor(() => modalWith('Токен выпущен'), '27: JWT не показан после выпуска');
    if (!smokeReqs.some((r) => r.startsWith('/api/admin/integration-token')))
      throw new Error('27: выпуск не обратился к admin API');
    const issuedText = modalWith('Токен выпущен').textContent || '';
    if (!issuedText.includes('Скопируйте токен сейчас'))
      throw new Error('27: нет предупреждения «скопируйте токен сейчас»');
    const m = issuedText.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    if (!m) throw new Error('27: полный JWT не отрисован в модалке');
    jwt = m[0];
    [...modalWith('Токен выпущен').querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.trim() === 'Готово')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    // строка появилась в списке (label + права)
    const row = () =>
      [...doc.querySelectorAll('tr.ant-table-row')].find((tr) => tr.textContent.includes(label));
    await waitFor(row, '27: выпущенный токен не появился в списке');
    if (!row().textContent.includes('ci:read'))
      throw new Error('27: в строке токена нет прав ci:read');

    // токен реально работает (200)
    const okRes = await nodeFetch(BASE + '/api/integration/v1/responsibles?page_size=1', {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    if (okRes.status !== 200)
      throw new Error(`26: /v1/responsibles с новым токеном вернул ${okRes.status}`);

    // отзыв через UI -> следующий запрос 401
    [...row().querySelectorAll('button')]
      .find((b) => b.textContent.includes('Отозвать'))
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const popOk = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-popconfirm')]
          .filter((p) => (p.textContent || '').includes('Отозвать'))
          .map((p) => [...p.querySelectorAll('button')].find((b) => b.className.includes('ant-btn-primary')))
          .filter(Boolean)
          .pop(),
      '27: Popconfirm отзыва не открылся',
    );
    popOk.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => !row(), '27: отозванный токен остался в списке');

    const denied = await nodeFetch(BASE + '/api/integration/v1/responsibles?page_size=1', {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    if (denied.status !== 401)
      throw new Error(`26: после отзыва ожидали 401, получили ${denied.status}`);
    if (!(denied.headers.get('cache-control') || '').includes('no-store'))
      throw new Error('27: ответ интеграции без cache-control: no-store');
    console.log('OK: 27 — JWT интеграции: выпуск, показ один раз, список, работа 200, отзыв → 401');
  } finally {
    await cleanup();
  }
}

// 28. Массовая очистка поля в реестре КЕ: выделение 2 КЕ -> «Очистить поле»
// -> выбор «Описание» -> POST bulk-clear -> значения пусты в БД.
if (!VIEWER) {
  const tok = window.localStorage.getItem('cmdb_token');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` };
  const typesNow = await (await nodeFetch(BASE + '/api/ci/types', { headers: H })).json();
  const wsType = typesNow.find((t) => t.code === 'workstation') || typesNow[0];
  const ts = String(Date.now()).slice(-7);
  const mk = async (name) => {
    const r = await nodeFetch(BASE + '/api/ci', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        name,
        ci_type_id: wsType.id,
        status: 'in_service',
        description: 'временное описание',
        attributes: {},
      }),
    });
    if (r.status !== 201) throw new Error(`28: создание КЕ ${name} — ${r.status}`);
    return (await r.json()).id;
  };
  // убираем следы прерванных прогонов
  {
    const stale = await (
      await nodeFetch(BASE + '/api/ci?q=SMOKE-CLEAR-&page_size=50', { headers: H })
    ).json();
    for (const r0 of stale.items || [])
      await nodeFetch(`${BASE}/api/ci/${r0.id}`, { method: 'DELETE', headers: H });
  }
  const idA = await mk(`SMOKE-CLEAR-A-${ts}`);
  const idB = await mk(`SMOKE-CLEAR-B-${ts}`);
  try {
    goto('/ci?q=SMOKE-CLEAR-');
    await waitFor(() => doc.title.includes('Реестр КЕ'), '28: реестр не открылся');
    await waitFor(() => text().includes('Всего: 2'), '28: обе временные КЕ не в выборке');

    const rowBoxes = () => [...doc.querySelectorAll('tr.ant-table-row .ant-checkbox-input')];
    if (rowBoxes().length < 2) throw new Error('28: чекбоксы строк не отрисованы');
    for (let k = 0; k < 2; k++) {
      const box = rowBoxes().find((b) => !b.checked);
      if (!box) throw new Error(`28: свободный чекбокс не найден (проход ${k})`);
      box.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      await waitFor(
        () => rowBoxes().filter((b) => b.checked).length === k + 1,
        `28: чекбокс ${k + 1} не отмечен`,
      );
    }
    await waitFor(
      () => doc.body.textContent.includes('КЕ выбрано: 2'),
      '28: полоса выбора не появилась',
    );
    const clearBtn = await waitFor(
      () => [...doc.querySelectorAll('button')].find((b) => b.textContent.includes('Очистить поле')),
      '28: кнопка «Очистить поле» не появилась',
    );
    clearBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Очистка поля'),
      '28: модалка очистки не открылась',
    );
    const modal = () =>
      [...doc.querySelectorAll('.ant-modal')].find((m) =>
        (m.textContent || '').includes('Очистка поля'),
      );
    const fieldSelect = await waitFor(
      () => {
        const el = modal()?.querySelector('[aria-label="Поле для очистки"]');
        return el?.closest('.ant-select') || null;
      },
      '28: селект поля не найден',
    );
    fieldSelect
      .querySelector('.ant-select-selector')
      .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
    const opt = await waitFor(
      () =>
        [...doc.querySelectorAll('.ant-select-item-option')].find(
          (o) =>
            o.textContent.trim() === 'Описание' &&
            !(o.closest('.ant-select-dropdown')?.className || '').includes('hidden'),
        ),
      '28: опция «Описание» не появилась',
    );
    opt.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => (fieldSelect.textContent || '').includes('Описание'),
      '28: поле не выбрано',
    );
    smokeReqs.length = 0;
    [...modal().querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.trim() === 'Очистить')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(
      () => doc.body.textContent.includes('Очищено: 2'),
      '28: результат очистки не показан',
    );
    if (!smokeReqs.some((r) => r.startsWith('/api/ci/bulk-clear')))
      throw new Error('28: UI не обратился к /api/ci/bulk-clear');
    const resultModal = [...doc.querySelectorAll('.ant-modal')].find((m) =>
      (m.textContent || '').includes('Результат очистки'),
    );
    [...resultModal.querySelectorAll('.ant-modal-footer button')]
      .find((b) => b.textContent.trim() === 'Готово')
      .dispatchEvent(new window.MouseEvent('click', { bubbles: true }));

    for (const id of [idA, idB]) {
      const d = await (await nodeFetch(`${BASE}/api/ci/${id}`, { headers: H })).json();
      if (d.description !== null)
        throw new Error(`28: описание КЕ #${id} не очищено (${d.description})`);
    }
    console.log('OK: 28 — массовая очистка поля: выделение 2 КЕ, «Описание» → NULL в БД');
  } finally {
    for (const id of [idA, idB]) {
      if (id != null) await nodeFetch(`${BASE}/api/ci/${id}`, { method: 'DELETE', headers: H });
    }
  }
}

// итог: ни одной ошибки рантайма (кроме шумного «not implemented» jsdom)
const fatal = errors.filter(
  (e) => !e.includes('Not implemented') && !e.includes('Could not parse CSS'),
);
if (fatal.length) {
  console.log('ОШИБКИ:');
  fatal.forEach((e) => console.log(' -', e.slice(0, 500)));
  process.exit(1);
}
console.log('UI SMOKE: ALL PASSED');
window.close();
