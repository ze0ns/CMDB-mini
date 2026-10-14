import { App as AntdApp, Skeleton, Spin } from 'antd';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import AsyncBoundary from './components/AsyncBoundary';

// R3-5: обёртка-макет (Layout/Menu/Dropdown + ленивый GlobalSearch) тоже
// асинхронная — страница /login не тянет её код и antd-зависимости шапки.
const AppLayout = lazy(() => import('./components/AppLayout'));

// Route-level code-splitting (P1-1): каждая страница грузится отдельным
// чанком по требованию. AppLayout/Login остаются в основном бандле.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const CIList = lazy(() => import('./pages/CIList'));
const CICard = lazy(() => import('./pages/CICard'));
const Topology = lazy(() => import('./pages/Topology'));
const ItAssets = lazy(() => import('./pages/ItAssets'));
const Employees = lazy(() => import('./pages/Employees'));
const MovementAct = lazy(() => import('./pages/MovementAct'));
const MovementJournal = lazy(() => import('./pages/MovementJournal'));
const Licenses = lazy(() => import('./pages/Licenses'));
const Login = lazy(() => import('./pages/Login'));
const Users = lazy(() => import('./pages/admin/Users'));
const CITypes = lazy(() => import('./pages/admin/CITypes'));
const Settings = lazy(() => import('./pages/admin/Settings'));
const Sync = lazy(() => import('./pages/admin/Sync'));
const Audit = lazy(() => import('./pages/admin/Audit'));

function Spinner() {
  return (
    <div className="center-block">
      <Spin size="large" />
    </div>
  );
}

// P1-3: скелетон на время загрузки ленивой страницы (первый вход) — вместо
// пустого экрана/спиннера страница «проявляется» своей формой: заголовок и
// блок таблицы. CLS → 0 (фиксированная высота блока).
function PageSkeleton() {
  return (
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: 24 }}>
      <Skeleton active title paragraph={false} />
      <div style={{ height: 24 }} />
      <div
        style={{
          border: '1px solid #f0f0f0',
          borderRadius: 8,
          padding: 16,
          background: '#fff',
        }}
      >
        <Skeleton active title={{ width: '100%' }} paragraph={{ rows: 8, width: '100%' }} />
      </div>
    </div>
  );
}

function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner />;
  // R3-2: помним, откуда вытеснили, — логин вернёт на исходный диплинк
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  return children;
}

// Админ-раздел (ТЗ 5: Администратор — полный доступ к конфигурации портала)
function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Spinner />;
  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;
  if (user.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    // R3-3: boundary НАД роутером — краш любой страницы, включая /login и
    // печать акта (/ci/:id/act/...), даёт экран восстановления, а не белый лист.
    // Внутренний AsyncBoundary в AppLayout остаётся: он сбрасывает ошибку
    // при смене маршрута (resetKey=pathname), внешний — страховка всего дерева.
    // R3-4: AntdApp — контекст message (App.useApp()) для всего дерева
    <AntdApp>
      <AsyncBoundary>
        <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={<PageSkeleton />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route
              element={
                <RequireAuth>
                  <AppLayout />
                </RequireAuth>
              }
            >
              <Route path="/" element={<Dashboard />} />
              <Route path="/ci" element={<CIList />} />
              <Route path="/ci/:id" element={<CICard />} />
              <Route path="/topology" element={<Topology />} />
              <Route path="/it-assets" element={<ItAssets />} />
              <Route path="/employees" element={<Employees />} />
              <Route path="/movements" element={<MovementJournal />} />
              <Route path="/licenses" element={<Licenses />} />
              <Route
                path="/admin/users"
                element={
                  <AdminRoute>
                    <Users />
                  </AdminRoute>
                }
              />
              <Route
                path="/admin/types"
                element={
                  <AdminRoute>
                    <CITypes />
                  </AdminRoute>
                }
              />
              <Route
                path="/admin/settings"
                element={
                  <AdminRoute>
                    <Settings />
                  </AdminRoute>
                }
              />
              <Route
                path="/admin/sync"
                element={
                  <AdminRoute>
                    <Sync />
                  </AdminRoute>
                }
              />
              <Route
                path="/admin/audit"
                element={
                  <AdminRoute>
                    <Audit />
                  </AdminRoute>
                }
              />
            </Route>
            <Route
              path="/ci/:id/act/:movementId"
              element={
                <RequireAuth>
                  <MovementAct />
                </RequireAuth>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </BrowserRouter>
        </AuthProvider>
      </AsyncBoundary>
    </AntdApp>
  );
}
