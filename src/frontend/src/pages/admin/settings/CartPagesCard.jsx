// CartPagesCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined, SyncOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Input, InputNumber, Space, Switch, Tag, Typography } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import { useSettingsLoader } from './shared';

export function CartPagesCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/cart-pages',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/cart-pages', { method: 'PUT', body: values });
      message.success('Настройки счётчика страниц сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await api('/api/admin/integrations/cart-pages/sync', { method: 'POST' });
      if (r.status === 'success') {
        message.success(`Страницы: обновлено ${r.updated ?? 0}, без счётчика ${r.missing ?? 0}`);
      } else if (r.status === 'skipped') {
        message.info(`Пропущено: ${r.message || 'источник недоступен'}`);
      } else {
        message.error(`Ошибка: ${r.message || 'синхронизация'}`);
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Card title={<Space size={8}>Zabbix: страницы печати
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <>
          <Typography.Paragraph type="secondary">
            Раз в цикл снимать lastvalue счётчика страниц (Zabbix item) каждого
            МФУ с zabbix_host_id в атрибут pages_total — на нём построены расход
            картриджей и рекомендации закупок.
          </Typography.Paragraph>
          <Form
            form={form}
            layout="vertical"
            onValuesChange={() => setDirty(true)}
            onFinish={onFinish}
          >
            <Form.Item name="enabled" label="Включить сбор счётчика" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              name="item_name_pattern"
              label="Имя Zabbix-item'а счётчика"
              rules={[{ required: true, message: 'Укажите имя item' }]}
            >
              <Input maxLength={128} placeholder="Page count total" />
            </Form.Item>
            <Form.Item name="interval_hours" label="Интервал, часов" rules={[{ required: true }]}>
              <InputNumber min={1} max={168} style={{ width: 160 }} />
            </Form.Item>
            <Space wrap>
              <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving} disabled={!loaded}>
                Сохранить
              </Button>
              <Button icon={<SyncOutlined spin={syncing} />} loading={syncing} onClick={syncNow}>
                Собрать сейчас
              </Button>
            </Space>
          </Form>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Интеграции: сервисные токены «список КЕ по ответственному» (шаг 6)
// ---------------------------------------------------------------------------