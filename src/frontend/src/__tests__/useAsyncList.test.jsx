// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import useAsyncList from '../hooks/useAsyncList';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// R1-2: контракт useAsyncList — abort предыдущего запроса, seq-guard
// («быстрый A→B: показан B»), ошибка/reload. Без JSX-синтаксиса — только React API.

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let container;
let hook;

function Probe({ fetcher, deps }) {
  hook = useAsyncList(fetcher, deps);
  return null;
}

function mount(fetcher, deps) {
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  container._root = root;
  act(() => {
    root.render(createElement(Probe, { fetcher, deps }));
  });
  return root;
}

function rerender(root, fetcher, deps) {
  act(() => {
    root.render(createElement(Probe, { fetcher, deps }));
  });
}

afterEach(() => {
  if (container) {
    container.remove();
    container = null;
  }
});

describe('useAsyncList', () => {
  it('быстрый A→B: поздний ответ A не перезаписывает B (seq-guard)', async () => {
    const a = deferred();
    const b = deferred();
    const signals = [];
    let call = 0;
    const fetcher = (signal) => {
      signals.push(signal);
      call += 1;
      return call === 1 ? a.promise : b.promise;
    };

    const root = mount(fetcher, ['A']);
    rerender(root, fetcher, ['B']);

    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true); // предыдущий запрос отменён

    await act(async () => {
      b.resolve('ДАННЫЕ-B');
      await b.promise;
    });
    expect(hook.data).toBe('ДАННЫЕ-B');

    // A приходит ПОЗЖИ B — не должен затереть
    await act(async () => {
      a.resolve('ДАННЫЕ-A-ПОЗДНИЙ');
      await a.promise;
    });
    expect(hook.data).toBe('ДАННЫЕ-B');
    expect(hook.loading).toBe(false);
    expect(hook.error).toBeNull();
  });

  it('unmount отменяет незавершённый запрос и не вызывает setState', async () => {
    const a = deferred();
    const signals = [];
    const root = mount(
      (signal) => {
        signals.push(signal);
        return a.promise;
      },
      ['x'],
    );
    expect(signals[0].aborted).toBe(false);
    act(() => root.unmount());
    expect(signals[0].aborted).toBe(true);
    // поздний ответ после unmount — тихий no-op (бросился бы на setState)
    await act(async () => {
      a.resolve('поздний');
      await a.promise;
    });
  });

  it('ошибка → error (текст) и loading=false; reload() повторяет загрузку', async () => {
    let call = 0;
    const fetcher = () => {
      call += 1;
      return call === 1
        ? Promise.reject(new Error('Сервер недоступен'))
        : Promise.resolve('ок-после-retry');
    };
    mount(fetcher, ['x']);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.error).toBe('Сервер недоступен');
    expect(hook.loading).toBe(false);

    act(() => hook.reload());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.data).toBe('ок-после-retry');
    expect(hook.error).toBeNull();
  });

  it('AbortError — не считается ошибкой (отмена штатная)', async () => {
    const d = deferred();
    mount(
      (signal) =>
        new Promise((_res, rej) => {
          signal.addEventListener('abort', () =>
            rej(Object.assign(new Error('canceled'), { name: 'AbortError' })),
          );
          d.promise.catch(() => {});
        }),
      ['x'],
    );
    // смена deps отменяет предыдущий AbortError-промирис — это штатная отмена
    rerender(container._root, () => Promise.resolve('B'), ['y']);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hook.error).toBeNull();
    expect(hook.data).toBe('B');
  });
});
