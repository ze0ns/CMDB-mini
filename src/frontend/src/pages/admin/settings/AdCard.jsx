// AdCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Input, InputNumber, Space, Switch, Tag } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import { useSettingsLoader } from './shared';

export function AdCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/ad',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/ad', { method: 'PUT', body: values });
      message.success('Настройки AD сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Active Directory (LDAP)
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
          <Form.Item
            name="server"
            label="Сервер"
            style={{ flex: 2 }}
            rules={[{ required: true, message: 'Укажите сервер' }]}
          >
            <Input placeholder="ldaps://ad.example.local" />
          </Form.Item>
          <Form.Item name="use_ssl" label="SSL" valuePropName="checked" style={{ flex: 1 }}>
            <Switch />
          </Form.Item>
        </Space>
        <Form.Item name="base_dn" label="Base DN">
          <Input placeholder="DC=example,DC=local" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item
            name="users_base_dn"
            label="Base DN сотрудников (objectClass=user)"
            style={{ flex: 2 }}
          >
            <Input placeholder="OU=Users,DC=example,DC=local (пусто — как Base DN)" />
          </Form.Item>
          <Form.Item
            name="users_filter"
            label="Доп. фильтр сотрудников"
            style={{ flex: 1 }}
          >
            <Input placeholder="(department=ИТ)" />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="bind_dn" label="Bind DN" style={{ flex: 2 }}>
            <Input placeholder="CN=svc-cmdb,OU=Service,DC=example,DC=local" />
          </Form.Item>
          <Form.Item name="bind_password" label="Пароль (*** — не изменять)" style={{ flex: 1 }}>
            <Input.Password autoComplete="off" />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="sync_hour" label="Час синхронизации (UTC)" style={{ flex: 1 }}>
            <InputNumber min={0} max={23} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="stale_days" label="Устаревание пароля, дней" style={{ flex: 1 }}>
            <InputNumber min={1} max={720} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="page_size" label="Размер страницы" style={{ flex: 1 }}>
            <InputNumber min={100} max={5000} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        <Form.Item name="enabled" label="Автосинхронизация включена" valuePropName="checked">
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
// Настройки аутентификации (ТЗ 7.3)
// ---------------------------------------------------------------------------