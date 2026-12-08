// AuthCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Input, InputNumber, Select, Space, Switch, Tag } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import { useSettingsLoader } from './shared';

export function AuthCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/auth',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/auth', { method: 'PUT', body: values });
      message.success('Настройки аутентификации сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const authMode = Form.useWatch('auth_mode', form);

  return (
    <Card title={<Space size={8}>Аутентификация
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
        form={form}
        layout="vertical"
        onValuesChange={() => setDirty(true)}
        onFinish={onFinish}
    >
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="auth_mode" label="Режим" style={{ flex: 1 }}>
            <Select
              options={[
                { value: 'local', label: 'локальные пароли' },
                { value: 'ldap', label: 'корпоративный домен (LDAP)' },
              ]}
            />
          </Form.Item>
          <Form.Item name="default_role" label="Роль для новых LDAP-пользователей" style={{ flex: 1 }}>
            <Select
              options={[
                { value: 'viewer', label: 'Хелпдеск (читатель)' },
                { value: 'engineer', label: 'Инженер ИТ (редактор)' },
                { value: 'admin', label: 'Администратор' },
              ]}
            />
          </Form.Item>
        </Space>

        {authMode === 'ldap' && (
          <>
            <Space size="middle" style={{ display: 'flex' }}>
              <Form.Item name="ldap_server" label="LDAP-сервер" style={{ flex: 2 }}>
                <Input placeholder="ad.example.local" />
              </Form.Item>
              <Form.Item name="ldap_port" label="Порт" style={{ flex: 1 }}>
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item name="ldap_use_ssl" label="SSL" valuePropName="checked" style={{ flex: 1 }}>
                <Switch />
              </Form.Item>
            </Space>
            <Form.Item name="ldap_base_dn" label="Base DN">
              <Input placeholder="DC=example,DC=local" />
            </Form.Item>
            <Form.Item name="ldap_user_filter" label="Фильтр пользователей">
              <Input placeholder="(&(objectClass=user)(sAMAccountName={username}))" />
            </Form.Item>
            <Space size="middle" style={{ display: 'flex' }}>
              <Form.Item name="ldap_bind_dn" label="Bind DN" style={{ flex: 2 }}>
                <Input />
              </Form.Item>
              <Form.Item
                name="ldap_bind_password"
                label="Пароль (*** — не изменять)"
                style={{ flex: 1 }}
              >
                <Input.Password autoComplete="off" />
              </Form.Item>
            </Space>
          </>
        )}

        <Form.Item
          name="allow_dev_header"
          label="Dev-заголовок X-Username (только dev; нужен AUTH_ALLOW_DEV_HEADER=true)"
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={!loaded}
        >
          Сохранить
        </Button>
      </Form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Реквизиты организации (для печатного акта приёма-передачи)
// ---------------------------------------------------------------------------