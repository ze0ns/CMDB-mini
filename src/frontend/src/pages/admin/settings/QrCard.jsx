// QrCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Form, Select, Space, Tag } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import { CI_QR_FIELD_OPTIONS } from '../../../qrFields';
import { useSettingsLoader } from './shared';

export function QrCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/qr',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/qr', {
        method: 'PUT',
        body: { fields: values.fields },
      });
      message.success('Настройки QR-кода сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>QR-коды
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading} style={{ marginTop: 16 }}>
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
            name="fields"
            label="Поля КЕ в QR-коде"
            extra="Порядок = порядок строк в QR. Можно ввести ключ любого атрибута (например, rack) и нажать Enter. Пустые значения не кодируются."
            rules={[{ required: true, message: 'Выберите хотя бы одно поле' }]}
          >
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="ID, Имя, Тип, Инвентарный номер…"
              optionFilterProp="label"
              tokenSeparators={[',']}
              options={CI_QR_FIELD_OPTIONS}
            />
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
// Жизненные циклы: редактируемые подписи/цвета/порядок этапов (настройка
// `lifecycle`). Коды этапов (= значения enum) неизменяемы — правится витрина.
// ---------------------------------------------------------------------------