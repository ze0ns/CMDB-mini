import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, clearToken, setToken } from '../api';

// R1-1: api() с signal/timeout + ApiError.isValidation (UI-план §11.1).

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

beforeEach(() => {
  clearToken();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api(): ошибки', () => {
  it('422 pydantic → русское сообщение и isValidation', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        jsonResponse(422, {
          detail: [{ loc: ['body', 'name'], msg: 'Field required', type: 'missing' }],
        }),
    );
    await expect(api('/api/x', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 422,
      isValidation: true,
      message: 'Некорректные данные (поля: name)',
    });
  });

  it('500 со строковым detail → текст сервера', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse(500, { detail: 'Внутренняя ошибка' }));
    const e = await api('/api/x').catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toBe('Внутренняя ошибка');
    expect(e.isValidation).toBe(false);
  });

  it('401: без location.assign — soft-событие cmdb:unauthorized + снятие токена (R3-2)', async () => {
    setToken('t');
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      value: { pathname: '/ci', assign },
      writable: true,
      configurable: true,
    });
    vi.stubGlobal('fetch', async () => jsonResponse(401, { detail: 'нет' }));
    let fired = 0;
    const onEv = () => {
      fired += 1;
    };
    window.addEventListener('cmdb:unauthorized', onEv);
    await expect(api('/api/x')).rejects.toMatchObject({ status: 401 });
    window.removeEventListener('cmdb:unauthorized', onEv);
    expect(localStorage.getItem('cmdb_token')).toBeNull();
    expect(assign).not.toHaveBeenCalled(); // R3-2: никакой полной перезагрузки SPA
    expect(fired).toBe(1); // RequireAuth сам уведёт на /login с state.from

    // redirectOn401:false (напр. restore/login) — без события, токен на месте
    setToken('t2');
    fired = 0;
    window.addEventListener('cmdb:unauthorized', onEv);
    await expect(api('/api/x', { redirectOn401: false })).rejects.toMatchObject({ status: 401 });
    window.removeEventListener('cmdb:unauthorized', onEv);
    expect(fired).toBe(0);
    expect(localStorage.getItem('cmdb_token')).toBe('t2');
  });
});

describe('api(): отмена и таймаут', () => {
  it('внешний signal отменяет запрос AbortError (не оборачивается)', async () => {
    const ac = new AbortController();
    vi.stubGlobal(
      'fetch',
      (_url, { signal }) =>
        new Promise((_res, rej) => {
          signal.addEventListener('abort', () =>
            rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const p = api('/api/slow', { signal: ac.signal });
    ac.abort(); // «отмена предыдущего запроса при новом» — как делает useAsyncList
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('timeout прерывает зависший fetch и даёт понятную ошибку', async () => {
    vi.stubGlobal('fetch', (_url, { signal }) =>
      new Promise((_res, rej) => {
        signal.addEventListener('abort', () =>
          rej(
            Object.assign(new Error('TimeoutError'), {
              name: 'TimeoutError',
            }),
          ),
        );
      }),
    );
    await expect(api('/api/hang', { timeout: 30 })).rejects.toMatchObject({
      status: 0,
      message: 'Превышено время ожидания запроса',
    });
  });
});
