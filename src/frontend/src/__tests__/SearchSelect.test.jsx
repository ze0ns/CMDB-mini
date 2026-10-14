// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import SearchSelect from '../components/SearchSelect';

// R2-2/R2-3: серверный поиск в пикерах — debounce + abort + bounded page_size.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function okJson(body) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let container;
let calls; // { url, signal }

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', async (url, init) => {
    calls.push({ url: String(url), signal: init?.signal });
    return okJson({ items: [{ id: 7, name: 'Найденное-ПО' }], total: 1 });
  });
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

function mount() {
  const root = createRoot(container);
  act(() => {
    root.render(createElement(SearchSelect, { url: '/api/x', placeholder: 'поиск' }));
  });
  return root;
}

function typeInto(input, value) {
  input.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

async function settle(ms = 420) {
  await act(async () => {
    await sleep(ms); // debounce 300 + сеть
  });
}

describe('SearchSelect', () => {
  it('монтируется с первой страницей (page_size ≤ 50), без q', async () => {
    mount();
    await settle();
    const first = calls[0];
    expect(first.url).toContain('page_size=20');
    expect(first.url).not.toContain('q=');
  });

  it('10 набранных символов → ≤ 3 запроса, последний с полным q (R2-3)', async () => {
    mount();
    await settle();
    const input = container.querySelector('input');
    expect(input).toBeTruthy();
    const typed = '0123456789';
    for (let i = 1; i <= typed.length; i += 1) {
      act(() => typeInto(input, typed.slice(0, i)));
    }
    await settle();
    const searchCalls = calls.filter((c) => c.url.includes('q='));
    expect(searchCalls.length).toBeLessThanOrEqual(2); // debounce: один пакет = один запрос
    const last = searchCalls[searchCalls.length - 1];
    expect(last.url).toContain(`q=${encodeURIComponent(typed)}`);
  });

  it('предыдущий НЕЗАВЕРШЁННЫЙ запрос отменяется (abort) при новом', async () => {
    // висящие fetch'и с q — только так можно наблюдать abort in-flight
    vi.stubGlobal(
      'fetch',
      (url, init) =>
        new Promise((resolve, reject) => {
          calls.push({ url: String(url), signal: init?.signal });
          if (!String(url).includes('q=')) {
            resolve(okJson({ items: [], total: 0 }));
            return;
          }
          init.signal.addEventListener('abort', () =>
            reject(Object.assign(new Error(' canceled'), { name: 'AbortError' })),
          );
        }),
    );
    mount();
    await settle();
    const input = container.querySelector('input');
    act(() => typeInto(input, 'ab'));
    await settle();
    const first = calls[calls.length - 1]; // q=ab висит
    expect(first.url).toContain('q=ab');
    expect(first.signal.aborted).toBe(false);

    act(() => typeInto(input, 'abc'));
    await settle();
    // «ab» отменён, как только ушёл «abc»
    expect(first.signal.aborted).toBe(true);
    const last = calls[calls.length - 1];
    expect(last.url).toContain('q=abc');
    expect(last.signal.aborted).toBe(false);
  });
});
