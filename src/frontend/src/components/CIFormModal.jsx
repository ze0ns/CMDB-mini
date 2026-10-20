import { useEffect, useState } from 'react';
import { App as AntdApp, DatePicker, Form, Input, InputNumber, Modal, Select, Switch } from 'antd';
import { api } from '../api';
import SearchSelect from './SearchSelect';
import useDirtyClose from '../hooks/useDirtyClose';
import { parseISODate, toISODate } from '../lib/format';
import { STATUS_META } from '../status';

// Форма КЕ: создание, редактирование и копирование (ТЗ 4.1/6.3).
// duplicate=true: те же поля, что у ci, но submit — POST (новая КЕ), имя с
// суффиксом «(копия)»; zabbix_host_id сознательно не копируется (уникален).
// Атрибуты рендерятся динамически по конструктору атрибутов выбранного типа.
export default function CIFormModal({ open, ci, types, onClose, onSaved, duplicate = false }) {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4: guard незакрытой заполненной формы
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
      // R4-4: date-атрибуты — в dayjs для DatePicker, json — в текст для
      // JSON-редактора (обратно сериализуем в onFinish)
      const cTypes = types.find((t) => t.id === ci.ci_type_id);
      const cDefs = cTypes ? [...cTypes.attribute_defs] : [];
      const attrs = { ...(ci.attributes || {}) };
      for (const d of cDefs) {
        const v = attrs[d.key];
        if (v == null) continue;
        if (d.field_type === 'date' && typeof v === 'string') attrs[d.key] = parseISODate(v);
        if (d.field_type === 'json' && typeof v === 'object') attrs[d.key] = JSON.stringify(v, null, 2);
      }
      form.setFieldsValue({
        name: duplicate ? `${ci.name} (копия)` : ci.name,
        ci_type_id: ci.ci_type_id,
        status: ci.status,
        description: ci.description,
        managed_by: ci.managed_by,
        attributes: attrs,
      });
    } else {
      const first = types[0]?.id ?? null;
      form.resetFields();
      setTypeId(first);
      form.setFieldsValue({ ci_type_id: first, status: 'purchased' });
    }
  }, [open, ci, types, form, duplicate]);

  const onTypeChange = (value) => {
    setTypeId(value);
    form.setFieldsValue({ attributes: {} });
  };

  const onFinish = async (values) => {
    setSaving(true);
    try {
      // R4-4: сериализация date (dayjs→ISO) и json (текст→объект)
    const attrs = { ...(values.attributes || {}) };
    for (const d of defs) {
      const v = attrs[d.key];
      if (v === undefined) continue;
      if (d.field_type === 'date') attrs[d.key] = toISODate(v) ?? (typeof v === 'string' ? v : null);
      if (d.field_type === 'json') {
        if (typeof v === 'string' && v.trim()) attrs[d.key] = JSON.parse(v);
        else if (typeof v !== 'object') delete attrs[d.key];
      }
    }
    const payload = { ...values, attributes: attrs };
      if (ci && !duplicate) {
        await api(`/api/ci/${ci.id}`, { method: 'PATCH', body: payload });
        message.success('КЕ обновлена');
      } else {
        await api('/api/ci', { method: 'POST', body: payload });
        message.success(duplicate ? 'КЕ скопирована' : 'КЕ создана');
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
    if (d.field_type === 'date') {
      // R4-4: валидная дата вместо свободного текста (бэк требует YYYY-MM-DD)
      return (
        <Form.Item key={d.key} name={['attributes', d.key]} label={d.label} rules={rules}>
          <DatePicker style={{ width: '100%' }} format="DD.MM.YYYY" />
        </Form.Item>
      );
    }
    if (d.field_type === 'json') {
      return (
        <Form.Item
          key={d.key}
          name={['attributes', d.key]}
          label={d.label}
          rules={[
            ...rules,
            {
              validator: (_r, v) => {
                if (!v || !String(v).trim()) return Promise.resolve();
                try {
                  const parsed = JSON.parse(v);
                  if (typeof parsed !== 'object' || parsed === null)
                    return Promise.reject(new Error('Ожидается JSON-объект или массив'));
                  return Promise.resolve();
                } catch {
                  return Promise.reject(new Error('Некорректный JSON'));
                }
              },
            },
          ]}
        >
          <Input.TextArea rows={3} placeholder='{"ключ": "значение"}' />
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
      title={duplicate ? `Копирование: ${ci?.name}` : ci ? `Редактирование: ${ci.name}` : 'Новая КЕ'}
      okText={duplicate ? 'Создать копию' : ci ? 'Сохранить' : 'Создать'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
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
              // скрытый настройкой этап не предлагается (текущее значение КЕ
              // остаётся видимым, чтобы редактирование его не теряло)
              <Select.Option key={value} value={value} disabled={meta.hidden === true}>
                {meta.label}
                {meta.hidden === true ? ' (скрыт)' : ''}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="description" label="Описание">
          <Input.TextArea rows={2} />
        </Form.Item>
        {/* R4-4: ФИО подсказывается справочником сотрудников (бэк привязывает
            КЕ по точному совпадению), но ручной ввод остаётся возможен */}
        <Form.Item name="managed_by" label="Ответственный">
          <SearchSelect
            free
            url="/api/employees"
            extraParams={{ active_only: 'true' }}
            label={(e) => (e.department ? `${e.full_name} — ${e.department}` : e.full_name)}
            valueKey={(e) => e.full_name}
            placeholder="ФИО — поиск по справочнику"
            aria-label="Ответственный"
          />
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
