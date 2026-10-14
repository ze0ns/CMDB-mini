import { useEffect, useState } from 'react';
import { App as AntdApp, Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import { api } from '../api';
import { STATUS_META } from '../status';

// Форма КЕ: создание и редактирование (ТЗ 4.1/6.3).
// Атрибуты рендерятся динамически по конструктору атрибутов выбранного типа.
export default function CIFormModal({ open, ci, types, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [typeId, setTypeId] = useState(null);

  const typeDef = types.find((t) => t.id === typeId);
  const defs = typeDef
    ? [...typeDef.attribute_defs].sort((a, b) => a.sort_order - b.sort_order)
    : [];

  useEffect(() => {
    if (!open) return;
    if (ci) {
      setTypeId(ci.ci_type_id);
      form.setFieldsValue({
        name: ci.name,
        ci_type_id: ci.ci_type_id,
        status: ci.status,
        description: ci.description,
        managed_by: ci.managed_by,
        attributes: ci.attributes || {},
      });
    } else {
      const first = types[0]?.id ?? null;
      form.resetFields();
      setTypeId(first);
      form.setFieldsValue({ ci_type_id: first, status: 'purchased' });
    }
  }, [open, ci, types, form]);

  const onTypeChange = (value) => {
    setTypeId(value);
    form.setFieldsValue({ attributes: {} });
  };

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const payload = { ...values, attributes: values.attributes || {} };
      if (ci) {
        await api(`/api/ci/${ci.id}`, { method: 'PATCH', body: payload });
        message.success('КЕ обновлена');
      } else {
        await api('/api/ci', { method: 'POST', body: payload });
        message.success('КЕ создана');
      }
      onSaved();
      onClose();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const renderAttr = (d) => {
    const rules = d.required
      ? [{ required: true, message: `Укажите «${d.label}»` }]
      : [];
    if (d.field_type === 'boolean') {
      return (
        <Form.Item
          key={d.key}
          name={['attributes', d.key]}
          label={d.label}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
      );
    }
    if (d.field_type === 'integer') {
      return (
        <Form.Item key={d.key} name={['attributes', d.key]} label={d.label} rules={rules}>
          <InputNumber style={{ width: '100%' }} />
        </Form.Item>
      );
    }
    if (d.field_type === 'select') {
      return (
        <Form.Item key={d.key} name={['attributes', d.key]} label={d.label} rules={rules}>
          <Select
            allowClear
            options={((d.options || {}).values || []).map((v) => ({
              value: v,
              label: v,
            }))}
          />
        </Form.Item>
      );
    }
    return (
      <Form.Item key={d.key} name={['attributes', d.key]} label={d.label} rules={rules}>
        <Input />
      </Form.Item>
    );
  };

  return (
    <Modal
      open={open}
      title={ci ? `Редактирование: ${ci.name}` : 'Новая КЕ'}
      okText={ci ? 'Сохранить' : 'Создать'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onClose}
      width={640}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="name"
          label="Имя КЕ"
          rules={[{ required: true, message: 'Введите имя' }]}
        >
          <Input maxLength={256} />
        </Form.Item>
        <Form.Item
          name="ci_type_id"
          label="Тип КЕ"
          rules={[{ required: true, message: 'Выберите тип' }]}
        >
          <Select onChange={onTypeChange}>
            {types.map((t) => (
              <Select.Option key={t.id} value={t.id}>
                {t.name}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="status" label="Статус жизненного цикла">
          <Select>
            {Object.entries(STATUS_META).map(([value, meta]) => (
              <Select.Option key={value} value={value}>
                {meta.label}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="description" label="Описание">
          <Input.TextArea rows={2} />
        </Form.Item>
        <Form.Item name="managed_by" label="Ответственный">
          <Input maxLength={256} />
        </Form.Item>
        {defs.length > 0 && (
          <>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Атрибуты</div>
            {defs.map(renderAttr)}
          </>
        )}
      </Form>
    </Modal>
  );
}
