// Обёртка fetch: Bearer-токен, единообразные ошибки, авто-logout по 401.
const TOKEN_KEY = 'cmdb_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `HTTP ${status}`);
    this.status = status;
  }
}

export async function api(
  path,
  { method = 'GET', body, auth = true, redirectOn401 = true } = {},
) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (auth && token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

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
    const text =
      typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map((d) => d.msg).join('; ')
          : `Ошибка ${res.status}`;
    throw new ApiError(res.status, text);
  }
  return data;
}
