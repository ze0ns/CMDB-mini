// OrgCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Input, Space, Tag } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import { useSettingsLoader } from './shared';

export function OrgCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/org',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/org', { method: 'PUT', body: values });
      message.success('Реквизиты организации сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Организация (для актов)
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
        <Form.Item name="organization" label="Наименование организации">
          <Input placeholder="ООО «Ромашка»" maxLength={256} />
        </Form.Item>
        <Form.Item name="city" label="Город">
          <Input placeholder="Москва" maxLength={128} />
        </Form.Item>
        <Form.Item
          name="basis"
          label="Основание по умолчанию"
          extra="Подставляется в акт при перемещении, если основание не указано вручную."
        >
          <Input placeholder="служебная записка" maxLength={2000} />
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
// Инвентарные номера: шаблон генерации + выдача номеров по фильтру
// ---------------------------------------------------------------------------