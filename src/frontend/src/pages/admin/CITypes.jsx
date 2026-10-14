import { EditOutlined, PlusOutlined } from '@ant-design/icons';
import {
  Button,
  Form,
  Input,
  InputNumber,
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
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDirtyClose from '../../hooks/useDirtyClose';
import useDocumentTitle from '../../hooks/useDocumentTitle';

// R4-8: справочник типов полей — из GET /api/ci/meta (единый источник с
// валидацией бэкенда); локальный список — фолбак до ответа сервера.
const FIELD_TYPES_LOCAL = [
  { value: 'string', label: 'Строка' },
  { value: 'integer', label: 'Число' },
  { value: 'boolean', label: 'Да/нет' },
  { value: 'date', label: 'Дата' },
  { value: 'select', label: 'Выбор из списка' },
  { value: 'json', label: 'JSON' },
];

export default function CITypes() {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [typeModal, setTypeModal] = useState({ open: false, type: null });
  const [attrModal, setAttrModal] = useState({
    open: false,
    type: null,
    attr: null,
  });

  // R1-2: abort + seq-guard из useAsyncList.
  const { data, loading, error, reload: load } = useAsyncList(
    (signal) => api('/api/ci/types', { signal }),
    [],
    { initial: [] },
  );
  const types = data ?? [];
  // R4-8: типы полей — с сервера (meta), фолбак — локальный список
  const { data: uiMeta } = useAsyncList((signal) => api('/api/ci/meta', { signal }), [], {
    initial: null,
  });
  const fieldTypes = uiMeta?.field_types?.length ? uiMeta.field_types : FIELD_TYPES_LOCAL;

  useDocumentTitle('Типы и атрибуты');

  const saveType = async (values) => {
    try {
      if (typeModal.type) {
        await api(`/api/ci/types/${typeModal.type.id}`, {
          method: 'PATCH',
          body: values,
        });
        message.success('Тип обновлён');
      } else {
        await api('/api/ci/types', { method: 'POST', body: values });
        message.success('Тип создан');
      }
      setTypeModal({ open: false, type: null });
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const saveAttr = async (values) => {
    const payload = { ...values };
    // R1-8: значения списка — только у select-типа; иначе options=null
    if (payload.field_type === 'select' && payload.__options) {
      payload.options = {
        values: payload.__options
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      };
    } else {
      payload.options = null;
    }
    delete payload.__options;
    try {
      if (attrModal.attr) {
        await api(`/api/ci/attributes/${attrModal.attr.id}`, {
          method: 'PATCH',
          body: payload,
        });
        message.success('Атрибут обновлён');
      } else {
        await api(`/api/ci/types/${attrModal.type.id}/attributes`, {
          method: 'POST',
          body: payload,
        });
        message.success('Атрибут добавлен');
      }
      setAttrModal({ open: false, type: null, attr: null });
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const attrColumns = [
    { title: 'Ключ', dataIndex: 'key', width: 160 },
    { title: 'Подпись', dataIndex: 'label' },
    {
      title: 'Тип',
      dataIndex: 'field_type',
      width: 140,
      render: (v) => {
        const ft = fieldTypes.find((f) => f.value === v);
        return <Tag>{ft ? ft.label : v}</Tag>;
      },
    },
    {
      title: 'Обязательный',
      dataIndex: 'required',
      width: 120,
      render: (v) => (v ? <Tag color="orange">да</Tag> : 'нет'),
    },
    {
      title: 'Порядок',
      dataIndex: 'sort_order',
      width: 90,
      align: 'right',
    },
    {
      title: '',
      key: 'actions',
      width: 70,
      render: (_, row) => (
        <Button
          size="small"
          icon={<EditOutlined />}
          title="Изменить атрибут"
          aria-label="Изменить атрибут"
          onClick={() => {
            const parent = types.find((t) => t.id === row.ci_type_id);
            setAttrModal({ open: true, type: parent, attr: row });
          }}
        />
      ),
    },
  ];

  const typeColumns = [
    { title: 'Код', dataIndex: 'code', width: 200, render: (v) => <Tag>{v}</Tag> },
    { title: 'Название', dataIndex: 'name' },
    {
      title: 'Атрибутов',
      key: 'count',
      width: 110,
      align: 'right',
      render: (_, row) => row.attribute_defs.length,
    },
    {
      title: '',
      key: 'actions',
      width: 230,
      render: (_, row) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => setAttrModal({ open: true, type: row, attr: null })}
          >
            Атрибут
          </Button>
          <Button
            size="small"
            icon={<EditOutlined />}
            onClick={() => setTypeModal({ open: true, type: row })}
          >
            Переименовать
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Типы КЕ и атрибуты"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Типы и атрибуты' },
        ]}
      />
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {error && <ErrorState error={error} onRetry={load} />}
        <Button
        type="primary"
        icon={<PlusOutlined />}
        onClick={() => setTypeModal({ open: true, type: null })}
      >
        Создать тип КЕ
      </Button>

      <DataTable
        columns={typeColumns}
        dataSource={types}
        loading={loading}
        pagination={{ pageSize: 50 }}
        expandable={{
          expandedRowRender: (row) => (
            <DataTable columns={attrColumns} dataSource={row.attribute_defs} pagination={false} size="small" />
          ),
        }}
      />

      <TypeModal
        open={typeModal.open}
        type={typeModal.type}
        onClose={() => setTypeModal({ open: false, type: null })}
        onSave={saveType}
      />
      <AttrModal
        open={attrModal.open}
        attr={attrModal.attr}
        fieldTypes={fieldTypes}
        onClose={() => setAttrModal({ open: false, type: null, attr: null })}
        onSave={saveAttr}
      />
      </Space>
    </>
  );
}

function TypeModal({ open, type, onClose, onSave }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const requestClose = useDirtyClose(form); // R4-4: закрыто с подтверждением, если есть ввод

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (type) form.setFieldsValue({ name: type.name });
  }, [open, type, form]);

  // R1-7: единый стиль — onOk submit'ит форму, реальные действия в onFinish;
  // невалидная форма не даёт unhandled rejection (antd сам подсветит ошибки).
  const onFinish = async (values) => {
    setSaving(true);
    try {
      await onSave(values);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={type ? `Тип КЕ: ${type.code}` : 'Новый тип КЕ'}
      okText={type ? 'Сохранить' : 'Создать'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={460}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        {!type && (
          <Form.Item
            name="code"
            label="Код (латиница, строчными)"
            rules={[
              { required: true, message: 'Введите код' },
              {
                pattern: /^[a-z][a-z0-9_]*$/,
                message: 'Только строчные латинские буквы, цифры и _',
              },
            ]}
          >
            <Input maxLength={64} />
          </Form.Item>
        )}
        <Form.Item
          name="name"
          label="Название"
          rules={[{ required: true, message: 'Введите название' }]}
        >
          <Input maxLength={128} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function AttrModal({ open, attr, onClose, onSave, fieldTypes }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const requestClose = useDirtyClose(form); // R4-4

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (attr) {
      form.setFieldsValue({
        label: attr.label,
        field_type: attr.field_type,
        required: attr.required,
        sort_order: attr.sort_order,
        __options: ((attr.options || {}).values || []).join(', '),
      });
    } else {
      form.setFieldsValue({ field_type: 'string', required: false, sort_order: 0 });
    }
  }, [open, attr, form]);

  const fieldType = Form.useWatch('field_type', form);

  // R1-7: form.submit() + onFinish (см. TypeModal)
  const onFinish = async (values) => {
    setSaving(true);
    try {
      await onSave(values);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={attr ? `Атрибут: ${attr.key}` : 'Новый атрибут'}
      okText={attr ? 'Сохранить' : 'Добавить'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={520}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        {!attr && (
          <Form.Item
            name="key"
            label="Ключ (латиница, строчными)"
            rules={[
              { required: true, message: 'Введите ключ' },
              {
                pattern: /^[a-z][a-z0-9_]*$/,
                message: 'Только строчные латинские буквы, цифры и _',
              },
            ]}
          >
            <Input maxLength={64} />
          </Form.Item>
        )}
        <Form.Item
          name="label"
          label="Подпись"
          rules={[{ required: true, message: 'Введите подпись' }]}
        >
          <Input maxLength={128} />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="field_type" label="Тип поля" style={{ flex: 1 }}>
            <Select options={fieldTypes} />
          </Form.Item>
          <Form.Item name="sort_order" label="Порядок" style={{ flex: 1 }}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        {fieldType === 'select' && (
          <Form.Item
            name="__options"
            label="Значения списка (через запятую)"
            rules={[{ required: true, message: 'Укажите хотя бы одно значение' }]}
            // R1-8: при смене типа поля на не-select поле unmount'ится и
            // вместе с ним уходит значение — иначе «мёртвые» options
            // перезаписывались бы в payload
            preserve={false}
          >
            <Input placeholder="высокий, средний, низкий" />
          </Form.Item>
        )}
        <Form.Item name="required" label="Обязательный атрибут" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}
