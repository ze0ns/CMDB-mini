import { DashboardOutlined, DatabaseOutlined, UserOutlined } from '@ant-design/icons';
import { Dropdown, Layout, Menu, Space, Tag, Typography } from 'antd';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { ROLE_COLORS, ROLE_LABELS } from '../status';

const { Sider, Header, Content } = Layout;

const MENU_ITEMS = [
  { key: '/', icon: <DashboardOutlined />, label: 'Дашборд' },
  { key: '/ci', icon: <DatabaseOutlined />, label: 'Реестр КЕ' },
];

export default function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const selectedKey = location.pathname.startsWith('/ci') ? '/ci' : '/';

  const userMenu = {
    items: [{ key: 'logout', label: 'Выйти' }],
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
          items={MENU_ITEMS}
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
          <Space size="middle">
            <UserOutlined />
            <span>{user?.full_name || user?.username}</span>
            <Tag color={ROLE_COLORS[user?.role]}>
              {ROLE_LABELS[user?.role] || user?.role}
            </Tag>
            <Dropdown menu={userMenu}>
              <a onClick={(e) => e.preventDefault()}>Выход</a>
            </Dropdown>
          </Space>
        </Header>
        <Content style={{ margin: 24 }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
