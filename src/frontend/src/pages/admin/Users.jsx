import { PlusOutlined, EditOutlined } from '@ant-design/icons';
import {
  Button,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Tag,
  App as AntdApp,
} from 'antd';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import DataTable from '../../components/DataTable';
import useDirtyClose from '../../hooks/useDirtyClose';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { fmtDateTime } from '../../lib/format';
import { ROLE_COLORS, ROLE_LABELS } from '../../status';

const ROLE_OPTIONS = Object.entries(ROLE_LABELS).map(([value, label]) => ({
  value,
  label,
}));

export default function Users() {
  const [modal, setModal] = useState({ open: false, user: null });

  // R1-2: abort + seq-guard из useAsyncList.
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api('/api/admin/users', { signal }),
    [],
    { initial: null },
  );
  const users = data ?? [];

  useDocumentTitle('Пользователи');

  const columns = [
    { title: 'Логин', dataIndex: 'username' },
    { title: 'ФИО', dataIndex: 'full_name', render: (v) => v || '—' },
    { title: 'E-mail', dataIndex: 'email', render: (v) => v || '—' },
    {
      title: 'Роль',
      dataIndex: 'role',
      width: 170,
      render: (r) => <Tag color={ROLE_COLORS[r]}>{ROLE_LABELS[r] || r}</Tag>,
    },
    {
      title: 'Источник',
      dataIndex: 'auth_source',
      width: 110,
      render: (v) => <Tag>{v === 'ldap' ? 'AD/LDAP' : 'локальный'}</Tag>,
    },
    {
      title: 'Доступ',
      dataIndex: 'is_active',
      width: 100,
      render: (v) =>
        v ? <Tag color="green">активен</Tag> : <Tag color="red">отключён</Tag>,
    },
    {
      title: 'Последний вход',
      dataIndex: 'last_login_at',
      width: 160,
      render: (v) => fmtDateTime(v),
    },
    {
      title: '',
      key: 'actions',
      width: 70,
      render: (_, row) => (
        <Button
          size="small"
          icon={<EditOutlined />}
          title="Изменить пользователя"
          aria-label={`Изменить пользователя ${row.username}`}
          onClick={() => setModal({ open: true, user: row })}
        />
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Пользователи"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Пользователи' },
        ]}
      />
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {error && <ErrorState error={error} onRetry={reload} />}
        <Space>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => setModal({ open: true, user: null })}
        >
          Создать пользователя
        </Button>
      </Space>

      <DataTable
        columns={columns}
        dataSource={users}
        loading={loading}
        pagination={{ pageSize: 50 }}
      />

      <UserModal
        open={modal.open}
        user={modal.user}
        onClose={() => setModal({ open: false, user: null })}
        onSaved={reload}
        onError={() => reload()}
      />
      </Space>
    </>
  );
}

function UserModal({ open, user, onClose, onSaved, onError }) {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (user) {
      form.setFieldsValue({
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        is_active: user.is_active,
      });
    } else {
      form.setFieldsValue({ role: 'viewer', is_active: true });
    }
  }, [open, user, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      if (user) {
        const payload = { ...values };
        if (!payload.password) delete payload.password;
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: payload });
        message.success('Пользователь обновлён');
      } else {
        await api('/api/admin/users', { method: 'POST', body: values });
        message.success('Пользователь создан');
      }
      onSaved();
      onClose();
    } catch (e) {
      message.error(e.message);
      onError && onError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={user ? `Пользователь: ${user.username}` : 'Новый пользователь'}
      okText={user ? 'Сохранить' : 'Создать'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={520}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        {!user && (
          <Form.Item
            name="username"
            label="Логин"
            rules={[
              { required: true, message: 'Введите логин' },
              { pattern: /^[a-zA-Z0-9_.@-]+$/, message: 'Недопустимые символы' },
            ]}
          >
            <Input autoComplete="off" />
          </Form.Item>
        )}
        <Form.Item name="full_name" label="ФИО">
          <Input maxLength={256} />
        </Form.Item>
        <Form.Item
          name="email"
          label="E-mail"
          rules={[{ type: 'email', message: 'Некорректный e-mail' }]}
        >
          <Input type="email" maxLength={256} />
        </Form.Item>
        <Form.Item name="role" label="Роль" rules={[{ required: true }]}>
          <Select options={ROLE_OPTIONS} />
        </Form.Item>
        {user && (
          <Form.Item name="is_active" label="Доступ в портал" valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
        <Form.Item
          name="password"
          label={user ? 'Новый пароль (оставьте пустым — без изменений)' : 'Пароль'}
          rules={user ? [] : [{ required: true, min: 8, message: 'Минимум 8 символов' }]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
