import {
  ApartmentOutlined,
  BarcodeOutlined,
  ContactsOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DownOutlined,
  GoldOutlined,
  InboxOutlined,
  ShoppingCartOutlined,
  HistoryOutlined,
  KeyOutlined,
  LogoutOutlined,
  MoonOutlined,
  PrinterOutlined,
  QrcodeOutlined,
  SearchOutlined,
  SettingOutlined,
  SunOutlined,
  SyncOutlined,
  TagsOutlined,
  TeamOutlined,
  ToolOutlined,
  TrademarkOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Avatar, Button, Dropdown, Layout, Menu, Space, Tag, Typography } from 'antd';
import { lazy, Suspense, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { useTheme } from '../theme';
import { ROLE_COLORS, ROLE_LABELS } from '../status';
import AsyncBoundary from './AsyncBoundary';

// R3-5: тяжёлый оверлей поиска (Modal + списки) — ленивым чанком:
// на /login и при обычном серфинге его код не грузится, пока не нажмут
// «Поиск»/Ctrl+K.
const GlobalSearch = lazy(() => import('./GlobalSearch'));

const { Sider, Header, Content } = Layout;

const MAIN_ITEMS = [
  { key: '/', icon: <DashboardOutlined />, label: 'Дашборд' },
  { key: '/ci', icon: <DatabaseOutlined />, label: 'Реестр КЕ' },
  { key: '/topology', icon: <ApartmentOutlined />, label: 'Топология' },
  { key: '/it-assets', icon: <GoldOutlined />, label: 'ИТ-Активы' },
  { key: '/cartridges', icon: <InboxOutlined />, label: 'Картриджи' },
  { key: '/requests', icon: <ShoppingCartOutlined />, label: 'Закупки (картриджи)' },
  { key: '/repairs', icon: <ToolOutlined />, label: 'Ремонты' },
  { key: '/cart-models', icon: <TagsOutlined />, label: 'Модели картриджей' },
  { key: '/employees', icon: <ContactsOutlined />, label: 'Сотрудники' },
  { key: '/movements', icon: <PrinterOutlined />, label: 'Журнал актов' },
  { key: '/labels', icon: <QrcodeOutlined />, label: 'Этикетки КЕ' },
  { key: '/licenses', icon: <TrademarkOutlined />, label: 'Лицензии и ПО' },
];

const ADMIN_ITEMS = [
  { key: '/admin/users', icon: <TeamOutlined />, label: 'Пользователи' },
  { key: '/admin/types', icon: <TagsOutlined />, label: 'Типы и атрибуты' },
  { key: '/admin/settings', icon: <SettingOutlined />, label: 'Настройки' },
  { key: '/admin/tokens', icon: <KeyOutlined />, label: 'Сервисные токены' },
  { key: '/admin/sync', icon: <SyncOutlined />, label: 'Синхронизация' },
  { key: '/admin/audit', icon: <HistoryOutlined />, label: 'Журнал аудита' },
  { key: '/admin/inventory', icon: <BarcodeOutlined />, label: 'Инвентарные №' },
];

export default function AppLayout() {
  const { user, logout, isAdmin } = useAuth();
  const { mode, toggle } = useTheme(); // R4-3
  const navigate = useNavigate();
  const location = useLocation();
  const [searchOpen, setSearchOpen] = useState(false);

  const items = isAdmin
    ? [
        ...MAIN_ITEMS,
        {
          key: '__admin__',
          label: 'Администрирование',
          type: 'group',
          children: ADMIN_ITEMS,
        },
      ]
    : MAIN_ITEMS;

  const pathname = location.pathname;
  const selectedKey = pathname.startsWith('/ci') ? '/ci' : pathname;

  const userMenu = {
    items: [{ key: 'logout', icon: <LogoutOutlined />, label: 'Выйти' }],
    onClick: ({ key }) => {
      if (key === 'logout') {
        logout();
        navigate('/login');
      }
    },
  };

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider breakpoint="lg" collapsedWidth={64}>
        <div className="logo">CMDB Портал</div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[selectedKey]}
          items={items}
          onClick={({ key }) => navigate(key)}
        />
      </Sider>
      <Layout>
        <Header className="app-header">
          <Typography.Text type="secondary">
            Управление конфигурацией ИТ
          </Typography.Text>
          <Space size="large" align="center">
            <Button
              icon={<SearchOutlined />}
              onClick={() => setSearchOpen(true)}
              style={{ display: 'flex', alignItems: 'center' }}
            >
              Поиск
              <kbd className="kbd-hint" style={{ marginLeft: 8, padding: '0 5px', fontSize: 11 }}>
                Ctrl+K
              </kbd>
            </Button>
            {/* R4-3: переключатель темы (доступное имя, состояние — aria-pressed) */}
            <Button
              type="text"
              aria-label={mode === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              aria-pressed={mode === 'dark'}
              title={mode === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
              icon={mode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
              onClick={toggle}
            />
            {/* R4-1: триггер — Button (был <Space cursor:pointer> — недостижим с клавиатуры) */}
            <Dropdown menu={userMenu} trigger={['click']}>
              <Button
                type="text"
                aria-label="Меню пользователя"
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px' }}
              >
                <Avatar size="small" icon={<UserOutlined />} />
                <span>{user?.full_name || user?.username}</span>
                <Tag color={ROLE_COLORS[user?.role]} style={{ marginInlineEnd: 0 }}>
                  {ROLE_LABELS[user?.role] || user?.role}
                </Tag>
                <DownOutlined style={{ fontSize: 10, color: 'var(--cmdb-text-secondary)' }} />
              </Button>
            </Dropdown>
          </Space>
        </Header>
        <Content className="app-content">
          <AsyncBoundary resetKey={pathname}>
            <Outlet />
          </AsyncBoundary>
        </Content>
      </Layout>
      <Suspense fallback={null}>
        <GlobalSearch
          open={searchOpen}
          onOpen={() => setSearchOpen(true)}
          onClose={() => setSearchOpen(false)}
        />
      </Suspense>
    </Layout>
  );
}
