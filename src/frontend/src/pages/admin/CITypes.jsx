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
  Table,
  Tag,
  message,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';

const FIELD_TYPES = [
  { value: 'string', label: 'Строка' },
  { value: 'integer', label: 'Число' },
  { value: 'boolean', label: 'Да/нет' },
  { value: 'date', label: 'Дата' },
  { value: 'select', label: 'Выбор из списка' },
  { value: 'json', label: 'JSON' },
];

export default function CITypes() {
  const [types, setTypes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [typeModal, setTypeModal] = useState({ open: false, type: null });
  const [attrModal, setAttrModal] = useState({
    open: false,
    type: null,
    attr: null,
  });

  const load = useCallback(() => {
    setLoading(true);
    api('/api/ci/types')
      .then(setTypes)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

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
    // значения списка → объект options {values: [...]}
    if (payload.__options) {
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
        const ft = FIELD_TYPES.find((f) => f.value === v);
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
          onClick={(e) => {
            e.stopPropagation();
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

      <Table
        rowKey="id"
        size="middle"
        loading={loading}
        columns={typeColumns}
        dataSource={types}
        pagination={false}
        expandable={{
          expandedRowRender: (row) => (
            <Table
              rowKey="id"
              size="small"
              columns={attrColumns}
              dataSource={row.attribute_defs}
              pagination={false}
            />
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

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (type) form.setFieldsValue({ name: type.name });
  }, [open, type, form]);

  const submit = async () => {
    const values = await form.validateFields();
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
      onOk={submit}
      onCancel={onClose}
      width={460}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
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

function AttrModal({ open, attr, onClose, onSave }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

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

  const submit = async () => {
    const values = await form.validateFields();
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
      onOk={submit}
      onCancel={onClose}
      width={520}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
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
            <Select options={FIELD_TYPES} />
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
