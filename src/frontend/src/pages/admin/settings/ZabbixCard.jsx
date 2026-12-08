// ZabbixCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Input, InputNumber, Select, Space, Switch, Tag } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { useSettingsLoader } from './shared';

export function ZabbixCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  // R4-4: типы КЕ для Select «тип по умолчанию» (раньше — свободный текст)
  const { data: zTypes } = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/zabbix',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/zabbix', { method: 'PUT', body: values });
      message.success('Настройки Zabbix сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Zabbix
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
        <Form.Item
          name="url"
          label="URL API"
          // R4-4: url-native инпут + форматная проверка (бэкенд требует HTTPS)
          rules={[
            { required: true, message: 'Укажите URL' },
            { type: 'url', message: 'Некорректный URL' },
          ]}
          extra="Только HTTPS. http:// вызывают редирект 301 и ошибку 412."
        >
          <Input type="url" placeholder="https://zabbix.example.local/api_jsonrpc.php" />
        </Form.Item>
        <Form.Item
          name="api_token"
          label="API-токен (*** — не изменять)"
          rules={[{ required: true, message: 'Укажите токен' }]}
        >
          <Input.Password autoComplete="off" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="sync_interval_hours" label="Интервал синхронизации, ч" style={{ flex: 1 }}>
            <InputNumber min={1} max={24} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="alarm_poll_seconds" label="Опрос аварий, сек" style={{ flex: 1 }}>
            <InputNumber min={10} max={3600} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        {/* R4-4: code типа — Select из справочника типов, не свободный текст */}
        <Form.Item name="default_type_code" label="Тип КЕ по умолчанию для импорта">
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="server"
            options={(zTypes ?? []).map((t) => ({ value: t.code, label: `${t.name} (${t.code})` }))}
          />
        </Form.Item>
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
// Сопоставление «узел сети Zabbix -> ИТ-Актив» (правила по имени узла)
// ---------------------------------------------------------------------------