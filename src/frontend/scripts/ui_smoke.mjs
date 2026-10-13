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
    // jsdom не умеет fetch — прокидываем нодный на тот же origin (прокси /api)
    window.fetch = (input, init) =>
      nodeFetch(typeof input === 'string' ? new URL(input, BASE).href : input, init);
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
await waitFor(() => text().includes('CMDB Portal') && text().includes('Войти'), 'login page');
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
for (const block of ['ИТ-активы по статусам', 'Проблемы с лицензиями', 'Zabbix: критичные алармы']) {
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
console.log('OK: глобальный поиск — оверлей и результаты по КЕ/активам/ПО');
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
await waitFor(() => text().includes('Всего:'), 'CI list');
if (![...doc.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/' && a.textContent === 'Главная'))
  throw new Error('breadcrumb «Главная» не отрисован в реестре КЕ');
if (!doc.title.includes('Реестр КЕ')) throw new Error(`document.title не обновлён: ${doc.title}`);
console.log('OK: реестр КЕ — таблица и пагинация загружены');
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

// 4d. P2-4: экспорт CSV с текущими фильтрами (файл скачивается в браузер)
const exportBtn = [...doc.querySelectorAll('button')].find((b) =>
  b.textContent.includes('Экспорт CSV'),
);
if (!exportBtn) throw new Error('кнопка «Экспорт CSV» не найдена в реестре КЕ');
exportBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const dl = await waitFor(() => doc.querySelector('a[download]'), 'csv download anchor');
if (!dl.getAttribute('download').startsWith('cmdb_ci_'))
  throw new Error(`имя CSV-файла реестра: ${dl.getAttribute('download')}`);
console.log(`OK: реестр КЕ — экспорт CSV (${dl.getAttribute('download')})`);

// 5. фильтр по типу через query-параметр
window.history.pushState({}, '', '/ci?type=server');
window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
await waitFor(() => text().includes('Всего:'), 'filtered list');
console.log('OK: фильтрация реестра работает');

// 5b. группировка по типу в реестре КЕ
const ciGroupSwitch = doc.querySelector('.ant-switch');
if (!ciGroupSwitch) throw new Error('переключатель «Группировать по типу» не найден');
ciGroupSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => doc.querySelectorAll('.grouped-table-group').length, 'grouped CI table');
if (doc.querySelector('.ant-pagination'))
  throw new Error('в режиме группировки пагинация не должна показываться');
console.log('OK: реестр КЕ — группировка по типу (секции со счётчиками)');
// вернуть обычный табличный вид
doc.querySelector('.ant-switch').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => text().includes('Всего:'), 'ungrouped CI list');

// 6. карточка КЕ (первый столбец — ссылка на КЕ).
// Клик по <Link> в jsdom иногда теряется: список успевает перерисоваться, и
// узел отсоединяется до всплытия события — тогда навигация не происходит
// (симптом: timeout [CI card] url=/ci?...). Поэтому повторяем клик по свежей
// ссылке, пока карточка не откроется; если URL уже /ci/<id> — просто ждём.
let cardOpened = false;
for (let attempt = 1; attempt <= 3 && !cardOpened; attempt += 1) {
  if (!/^\/ci\/[^/]+/.test(window.location.pathname)) {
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
  for (const btn of ['Редактировать', 'Установить ПО', 'Связь']) {
    if (text().includes(btn))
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
  await waitFor(() => text().includes('Всего:'), 'viewer CI list');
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
} else {
  // ---- режим администратора/инженера: CRUD и админ-раздел ----
  // 7. действия в карточке (admin/engineer — canWrite)
for (const btn of ['Редактировать', 'Связь', 'Установить ПО']) {
  if (!text().includes(btn)) throw new Error(`кнопка «${btn}» отсутствует в карточке (admin)`);
}
console.log('OK: карточка КЕ — кнопки действий (редактирование, связи, ПО) на месте');

// 8. топология (ТЗ 4.6: React Flow, ≤1.5 с, легенда)
goto('/topology');
await waitFor(() => text().includes('построение:'), 'topology page');
const graphNodeCount = await waitFor(
  () => doc.querySelectorAll('.react-flow__node').length,
  'graph nodes',
);
if (!text().includes('клик по узлу')) throw new Error('легенда графа не отрисована');
if (!/норма ≤ 1500 мс/.test(text())) throw new Error('норматив времени построения не показан');
console.log(`OK: топология — ${graphNodeCount} узлов, легенда и тайминг отрисованы`);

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
// очистка поиска узла: навигация на URL без q (q-sync в Topology сбросит
// qInput → qNorm='' → dims исчезнут). Детерминированный путь.
goto('/topology?status=in_service');
await waitFor(() => !doc.querySelector('.ci-node-dim'), 'topology dim cleared');
console.log('OK: топология — фильтр по статусу, поиск с подсветкой, легенда связей, полный экран');

// 9. «Лицензии и ПО» (ТЗ 4.5/6.5: утилизация, экспирация, CRUD)
goto('/licenses');
await waitFor(() => text().includes('Программное обеспечение ('), 'licenses page');
for (const header of ['Куплено', 'Доступно*', 'Истекает']) {
  if (!text().includes(header)) throw new Error(`столбец лицензий не отрисован: ${header}`);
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
assetExportBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const dlAssets = await waitFor(() => doc.querySelector('a[download]'), 'assets csv download');
if (!dlAssets.getAttribute('download').startsWith('cmdb_it_assets_'))
  throw new Error(`имя CSV-файла активов: ${dlAssets.getAttribute('download')}`);
console.log('OK: ИТ-Активы — экспорт CSV');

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

// 13. настройки интеграций/аутентификации (ТЗ 7.3)
goto('/admin/settings');
await waitFor(
  () => text().includes('Zabbix') && text().includes('Аутентификация') && text().includes('Active Directory'),
  'admin settings',
);
console.log('OK: настройки — Zabbix / AD / Аутентификация отрисованы');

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
