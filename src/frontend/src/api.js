// Обёртка fetch: Bearer-токен, единообразные ошибки, авто-logout по 401.
// R1-1 (UI-план §11.1): signal/timeout — единственный способ отмены запросов
// (useAsyncList строится на этом); ApiError.isValidation — для 422.
const TOKEN_KEY = 'cmdb_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `HTTP ${status}`);
    this.status = status;
    this.isValidation = status === 422;
  }
}

export async function api(
  path,
  { method = 'GET', body, auth = true, redirectOn401 = true, signal, timeout = 20000 } = {},
) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (auth && token) headers['Authorization'] = `Bearer ${token}`;

  // R1-1: таймаут всегда; внешний signal (от useAsyncList) отменяет тоже.
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(new DOMException('Таймаут запроса', 'TimeoutError')),
    timeout,
  );

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    // таймаут — понятная ошибка; отмена (AbortError) уходит вызывающему как есть
    if (e?.name === 'TimeoutError') throw new ApiError(0, 'Превышено время ожидания запроса');
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }

  if (res.status === 401 && redirectOn401) {
    clearToken();
    if (!window.location.pathname.startsWith('/login')) {
      window.location.assign('/login');
    }
    throw new ApiError(401, 'Требуется вход в систему');
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* пустое тело ответа */
  }

  if (!res.ok) {
    const detail = data && data.detail;
    let text;
    if (typeof detail === 'string') {
      text = detail;
    } else if (Array.isArray(detail)) {
      // R1-1: 422 pydantic — английские d.msg; показываем русскую причину
      // и перечисляем поля (последний сегмент loc: 'body.name' → 'name').
      const fields = detail
        .map((d) => {
          const loc = Array.isArray(d.loc) ? d.loc.filter((p) => typeof p === 'string') : [];
          return loc[loc.length - 1] || '';
        })
        .filter(Boolean)
        .join(', ');
      text = `Некорректные данные${fields ? ` (поля: ${fields})` : ''}`;
    } else {
      text = `Ошибка ${res.status}`;
    }
    throw new ApiError(res.status, text);
  }
  return data;
}

// Собрать все страницы списка (для режима группировки).
// Возвращает { items, total, truncated }. Ограничено cap записями.
export async function apiAll(path, params = {}, { pageSize = 200, cap = 2000, signal } = {}) {
  const items = [];
  let total = 0;
  for (let page = 1; ; page += 1) {
    const sp = new URLSearchParams({ ...params, page: String(page), page_size: String(pageSize) });
    const data = await api(`${path}?${sp}`, { signal });
    const batch = data.items || [];
    items.push(...batch);
    total = data.total ?? items.length;
    if (batch.length < pageSize || items.length >= total || items.length >= cap) break;
  }
  return { items, total, truncated: items.length < total };
}
