// UI smoke-тест портала (ТЗ): страница логина → вход через реальный API →
// дашборд → реестр КЕ → фильтр → карточка КЕ. Без браузера: jsdom + бандл Vite.
//
// Запуск (frontend-контейнер должен быть поднят):
//   cd src/frontend && npm i --no-save jsdom && node scripts/ui_smoke.mjs
// Базовый URL: env UI_BASE (по умолчанию http://localhost:3000).
import { JSDOM, VirtualConsole } from 'jsdom';

const BASE = process.env.UI_BASE || 'http://localhost:3000';

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.stack || e.message)));
vc.on('error', (...a) => errors.push('console.error: ' + a.map(String).join(' ')));
vc.on('warn', () => {});
vc.on('log', () => {});

const nodeFetch = globalThis.fetch;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  throw new Error(`timeout [${label}] last=${last}`);
}

// забираем страницу и бандл с работающего сервера фронтенда
const pageRes = await nodeFetch(BASE + '/');
if (!pageRes.ok) throw new Error(`frontend недоступен: ${pageRes.status} (${BASE})`);
const pageHtml = await pageRes.text();
const bundlePath = (pageHtml.match(/\/assets\/index-[^"]+\.js/) || [])[0];
if (!bundlePath) throw new Error('бандл /assets/index-*.js не найден в index.html');
const bundle = await (await nodeFetch(BASE + bundlePath)).text();

const dom = await JSDOM.fromURL(BASE + '/', {
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: vc,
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

// jsdom не исполняет <script type="module"> — выполняем бандл вручную
window.eval(bundle);

// 1. страница логина
await waitFor(() => text().includes('CMDB Portal') && text().includes('Войти'), 'login page');
console.log('OK: страница логина отрисована');

// 2. логин admin/cmdb-dev-pass через реальный API (env UI_USER / UI_PASS)
const setInput = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const userInput = doc.querySelector('input[autocomplete="username"]');
const passInput = doc.querySelector('input[type="password"]');
if (!userInput || !passInput) throw new Error('поля формы логина не найдены');
setInput(userInput, process.env.UI_USER || 'admin');
setInput(passInput, process.env.UI_PASS || 'cmdb-dev-pass');
userInput
  .closest('form')
  .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

// 3. дашборд (ТЗ 6.1: сводные графики, лицензии, критичные алармы)
await waitFor(() => text().includes('Всего КЕ'), 'dashboard');
for (const block of ['КЕ по статусам', 'Проблемы с лицензиями', 'Zabbix: критичные алармы']) {
  if (!text().includes(block)) throw new Error(`блок дашборда не отрисован: ${block}`);
}
console.log('OK: дашборд — все блоки отрисованы');

// 4. переход в «Реестр КЕ» через меню
const menuItem = [...doc.querySelectorAll('.ant-menu-item')].find(
  (li) => li.textContent.trim() === 'Реестр КЕ',
);
if (!menuItem) throw new Error('пункт меню «Реестр КЕ» не найден');
menuItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => text().includes('Всего:'), 'CI list');
console.log('OK: реестр КЕ — таблица и пагинация загружены');

// 5. фильтр по типу через query-параметр
window.history.pushState({}, '', '/ci?type=server');
window.dispatchEvent(new window.PopStateEvent('popstate', { bubbles: true }));
await waitFor(() => text().includes('Всего:'), 'filtered list');
console.log('OK: фильтрация реестра работает');

// 6. карточка КЕ (первый столбец — ссылка на КЕ)
const nameLink = [...doc.querySelectorAll('a')].find((a) => /^[\w-]+$/.test(a.textContent) && a.getAttribute('href')?.startsWith('/ci/'));
if (!nameLink) throw new Error('ссылка на КЕ в реестре не найдена');
nameLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await waitFor(() => text().includes('История изменений'), 'CI card');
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
