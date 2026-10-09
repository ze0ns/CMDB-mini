import { Spin } from 'antd';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import AppLayout from './components/AppLayout';
import Audit from './pages/admin/Audit';
import CITypes from './pages/admin/CITypes';
import Settings from './pages/admin/Settings';
import Sync from './pages/admin/Sync';
import Users from './pages/admin/Users';
import CICard from './pages/CICard';
import CIList from './pages/CIList';
import Dashboard from './pages/Dashboard';
import ItAssets from './pages/ItAssets';
import Licenses from './pages/Licenses';
import Login from './pages/Login';
import Topology from './pages/Topology';

function Spinner() {
  return (
    <div className="center-block">
      <Spin size="large" />
    </div>
  );
}

function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

// Админ-раздел (ТЗ 5: Администратор — полный доступ к конфигурации портала)
function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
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
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
