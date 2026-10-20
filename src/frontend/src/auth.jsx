import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api, clearToken, getToken, setToken } from './api';
import { bootstrapLifecycle, useLifecycle } from './lifecycle';
import useAsyncList from './hooks/useAsyncList';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // R1-2: восстановление сессии через useAsyncList — abort + guard вместо
  // «ногого» .then (setUser после unmount/повтора больше невозможен).
  const { data: restored, loading: restoring } = useAsyncList(
    (signal) =>
      getToken()
        ? api('/api/auth/me', { redirectOn401: false, signal }).catch(() => {
            clearToken();
            return null;
          })
        : Promise.resolve(null),
    [],
    { initial: null },
  );
  // результат ручного login/logout приоритетнее восстановленной сессии
  const [manualUser, setManualUser] = useState(undefined);

  // R3-2: 401 из api() — мягкий разлогин без перезагрузки: тушим сессию,
  // RequireAuth сам уведёт на /login с сохранением исходного пути (state.from).
  useEffect(() => {
    const onUnauthorized = () => {
      clearToken();
      setManualUser(null);
    };
    window.addEventListener('cmdb:unauthorized', onUnauthorized);
    return () => window.removeEventListener('cmdb:unauthorized', onUnauthorized);
  }, []);
  const user = manualUser !== undefined ? manualUser : restored;
  // витрина этапов жизненного цикла (настройка `lifecycle`): грузим при
  // сессии, перерисовываем всё дерево после применения
  useLifecycle();
  useEffect(() => {
    if (user) bootstrapLifecycle();
  }, [user]);
  // как и раньше: без токена восстановление не «грузит» (нет мигания Spin)
  const loading = restoring && Boolean(getToken());

  const login = useCallback(async (username, password) => {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: { username, password },
      auth: false,
      redirectOn401: false,
    });
    setToken(data.access_token);
    setManualUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(() => {
    clearToken();
    setManualUser(null);
  }, []);

  const value = useMemo(() => {
    const isAdmin = user?.role === 'admin';
    return {
      user,
      loading,
      login,
      logout,
      isAdmin,
      canWrite: isAdmin || user?.role === 'engineer',
    };
  }, [user, loading, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
