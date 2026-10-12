import {
  ApartmentOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DownOutlined,
  GoldOutlined,
  HistoryOutlined,
  LogoutOutlined,
  SettingOutlined,
  SyncOutlined,
  TagsOutlined,
  TeamOutlined,
  TrademarkOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Avatar, Dropdown, Layout, Menu, Space, Tag, Typography } from 'antd';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ROLE_COLORS, ROLE_LABELS } from '../status';
import AsyncBoundary from './AsyncBoundary';

const { Sider, Header, Content } = Layout;

const MAIN_ITEMS = [
  { key: '/', icon: <DashboardOutlined />, label: 'Дашборд' },
  { key: '/ci', icon: <DatabaseOutlined />, label: 'Реестр КЕ' },
  { key: '/topology', icon: <ApartmentOutlined />, label: 'Топология' },
  { key: '/it-assets', icon: <GoldOutlined />, label: 'ИТ-Активы' },
  { key: '/licenses', icon: <TrademarkOutlined />, label: 'Лицензии и ПО' },
];

const ADMIN_ITEMS = [
  { key: '/admin/users', icon: <TeamOutlined />, label: 'Пользователи' },
  { key: '/admin/types', icon: <TagsOutlined />, label: 'Типы и атрибуты' },
  { key: '/admin/settings', icon: <SettingOutlined />, label: 'Настройки' },
  { key: '/admin/sync', icon: <SyncOutlined />, label: 'Синхронизация' },
  { key: '/admin/audit', icon: <HistoryOutlined />, label: 'Журнал аудита' },
];

export default function AppLayout() {
  const { user, logout, isAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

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
        <div className="logo">CMDB Portal</div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[selectedKey]}
          items={items}
          onClick={({ key }) => navigate(key)}
        />
      </Sider>
      <Layout>
        <Header
          style={{
            background: '#fff',
            paddingInline: 24,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxShadow: '0 1px 4px rgba(0,21,41,0.08)',
          }}
        >
          <Typography.Text type="secondary">
            Управление конфигурацией ИТ
          </Typography.Text>
          <Dropdown menu={userMenu} trigger={['click']}>
            <Space size="small" style={{ cursor: 'pointer', padding: '0 4px' }}>
              <Avatar size="small" icon={<UserOutlined />} />
              <span>{user?.full_name || user?.username}</span>
              <Tag color={ROLE_COLORS[user?.role]} style={{ marginInlineEnd: 0 }}>
                {ROLE_LABELS[user?.role] || user?.role}
              </Tag>
              <DownOutlined style={{ fontSize: 10, color: '#8c8c8c' }} />
            </Space>
          </Dropdown>
        </Header>
        <Content style={{ margin: 24 }}>
          <AsyncBoundary resetKey={pathname}>
            <Outlet />
          </AsyncBoundary>
        </Content>
      </Layout>
    </Layout>
  );
}
