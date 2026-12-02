import { App as AntdApp, Alert, Form, Input, Modal, Select, Space, Tag, Typography } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { ASSET_STATUS_META } from '../status';
import useDirtyClose from '../hooks/useDirtyClose';

const CATEGORY_OPTIONS = [
  { value: 'equipment', label: 'Оборудование' },
  { value: 'service', label: 'Сервис' },
  { value: 'purchase', label: 'Закупка' },
  { value: 'other', label: 'Прочее' },
];

const STATUS_OPTIONS = Object.entries(ASSET_STATUS_META).map(([value, m]) => ({
  value,
  label: m.label,
}));

/**
 * Имя актива по умолчанию из выбранных КЕ: ровно один непустой
 * ответственный (прочие КЕ могут быть без него — мониторы, периферия) —
 * «РМ <ФИО>» (пример из ТЗ: ПК Макарчука → «РМ Макарчук»). Разные
 * владельцы или ни одного — пусто (имя вводит пользователь).
 */
export function suggestAssetName(cis) {
  const owners = [
    ...new Set((cis || []).map((c) => (c?.managed_by || '').trim()).filter(Boolean)),
  ];
  return owners.length === 1 ? `РМ ${owners[0]}` : '';
}

// Создание ИТ-актива из выделенных КЕ реестра: один запрос — актив и
// состав КЕ атомарно (backend /api/it-assets/from-cis).
export default function BulkAssetModal({ open, cis = [], onClose, onDone }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form);
  const [saving, setSaving] = useState(false);

  const suggested = useMemo(() => suggestAssetName(cis), [cis]);
  const commonOwner = useMemo(() => {
    const owners = [
      ...new Set(cis.map((c) => (c?.managed_by || '').trim()).filter(Boolean)),
    ];
    return owners.length === 1 ? owners[0] : undefined;
  }, [cis]);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    form.setFieldsValue({
      name: suggested,
      owner: commonOwner,
      category: 'equipment',
      status: 'in_use',
    });
  }, [open, suggested, commonOwner, form]);

  const shown = cis.slice(0, 8);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const asset = await api('/api/it-assets/from-cis', {
        method: 'POST',
        body: {
          name: values.name.trim(),
          asset_code: values.asset_code?.trim() || null,
          category: values.category,
          description: values.description?.trim() || null,
          owner: values.owner?.trim() || null,
          status: values.status,
          ci_ids: cis.map((c) => c.id),
        },
      });
      message.success(
        `ИТ-Актив «${asset.name}» создан, КЕ в составе: ${cis.length}`,
      );
      onDone?.(asset);
    } catch (e) {
      if (e.status === 409) message.error('Инвентарный номер уже занят активом');
      else message.error(e.message || 'Не удалось создать ИТ-Актив');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Создать ИТ-Актив из выбранных КЕ"
      open={open}
      onCancel={() => requestClose(onClose)}
      onOk={() => form.submit()}
      okText="Создать"
      cancelText="Отмена"
      confirmLoading={saving}
      destroyOnHidden
    >
      <Space direction="vertical" size="small" style={{ width: '100%', marginBottom: 8 }}>
        <Typography.Text type="secondary">
          В состав актива войдут выбранные КЕ ({cis.length}):
        </Typography.Text>
        <Space wrap size={4}>
          {shown.map((c) => (
            <Tag key={c.id}>{c.name}</Tag>
          ))}
          {cis.length > shown.length && (
            <Typography.Text type="secondary">и ещё {cis.length - shown.length}…</Typography.Text>
          )}
        </Space>
        {cis.length > 500 && (
          <Alert type="warning" showIcon message="Максимум 500 КЕ на один актив — часть строк не войдёт" />
        )}
      </Space>
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="name"
          label="Название актива"
          rules={[
            { required: true, message: 'Укажите название' },
            { max: 256, message: 'Не длиннее 256 символов' },
          ]}
        >
          <Input placeholder="Например: РМ Макарчук" aria-label="Название ИТ-актива" />
        </Form.Item>
        <Space wrap style={{ width: '100%' }} size={12}>
          <Form.Item name="category" label="Категория" style={{ minWidth: 180 }}>
            <Select options={CATEGORY_OPTIONS} aria-label="Категория ИТ-актива" />
          </Form.Item>
          <Form.Item name="status" label="Статус" style={{ minWidth: 180 }}>
            <Select options={STATUS_OPTIONS} aria-label="Статус ИТ-актива" />
          </Form.Item>
          <Form.Item
            name="asset_code"
            label="Инвентарный № актива"
            style={{ minWidth: 200 }}
            rules={[{ max: 64, message: 'Не длиннее 64 символов' }]}
          >
            <Input placeholder="необязательно" aria-label="Инвентарный номер ИТ-актива" />
          </Form.Item>
        </Space>
        <Form.Item name="owner" label="Владелец" rules={[{ max: 256 }]}>
          <Input placeholder="ФИО или подразделение" aria-label="Владелец ИТ-актива" />
        </Form.Item>
        <Form.Item name="description" label="Описание">
          <Input.TextArea rows={2} placeholder="необязательно" aria-label="Описание ИТ-актива" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
