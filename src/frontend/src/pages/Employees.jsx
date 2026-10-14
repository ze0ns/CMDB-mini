import {
  CloudDownloadOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { STATUS_META } from '../status';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export default function Employees() {
  const { isAdmin } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [types, setTypes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState({ open: false, employee: null });
  const [drawer, setDrawer] = useState({ open: false, employee: null });

  useDocumentTitle('Сотрудники');

  const page = Number(searchParams.get('page')) || 1;
  const pageSize = Number(searchParams.get('page_size')) || 20;
  const q = searchParams.get('q') || '';
  const activeOnly = searchParams.get('active_only') === '1';

  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);

  const updateParams = useCallback(
    (patch) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(patch).forEach(([key, value]) => {
          if (value === undefined || value === null || value === '') next.delete(key);
          else next.set(key, String(value));
        });
        return next;
      });
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (qDeb !== q) updateParams({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  useEffect(() => {
    api('/api/ci/types').then(setTypes).catch(() => setTypes([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (q) params.set('q', q);
    if (activeOnly) params.set('active_only', 'true');
    api(`/api/employees?${params}`)
      .then((d) => {
        if (cancelled) return;
        setRows(d.items);
        setTotal(d.total);
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [page, pageSize, q, activeOnly, refresh]);

  const reload = () => setRefresh((r) => r + 1);
  const typeName = (id) => types.find((t) => t.id === id)?.name || `#${id}`;

  const syncFromAd = async () => {
    setSyncing(true);
    try {
      const result = await api('/api/employees/sync', { method: 'POST' });
      if (result.status === 'skipped') {
        message.warning(result.message || 'Синхронизация не выполнена');
      } else if (result.status === 'error') {
        message.error(`Ошибка синхронизации: ${result.message}`);
      } else {
        message.success(
          `Из AD загружено: обработано ${result.processed}, создано ${result.created}, ` +
            `обновлено ${result.updated}` +
            (result.linked != null ? `, связано КЕ ${result.linked}` : ''),
        );
      }
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSyncing(false);
    }
  };

  const removeEmployee = async (id) => {
    try {
      await api(`/api/employees/${id}`, { method: 'DELETE' });
      message.success('Сотрудник удалён');
      reload();
    } catch (e) {
      message.error(e.message);
    }
  };

  const columns = [
    {
      title: 'ФИО',
      dataIndex: 'full_name',
      render: (name, row) => (
        <Typography.Link onClick={() => setDrawer({ open: true, employee: row })}>
          {name}
        </Typography.Link>
      ),
    },
    { title: 'Логин', dataIndex: 'username', width: 150, render: (v) => v || '—' },
    { title: 'Отдел', dataIndex: 'department', width: 180, render: (v) => v || '—' },
    { title: 'Должность', dataIndex: 'position', width: 180, render: (v) => v || '—' },
    { title: 'E-mail', dataIndex: 'email', width: 220, render: (v) => v || '—' },
    {
      title: 'КЕ',
      dataIndex: 'cis_count',
      width: 80,
      align: 'right',
      render: (v, row) => (
        <Typography.Link onClick={() => setDrawer({ open: true, employee: row })}>
          {v || 0}
        </Typography.Link>
      ),
    },
    {
      title: 'Источник',
      dataIndex: 'source',
      width: 110,
      render: (v) => <Tag>{v === 'ad' ? 'AD' : 'вручную'}</Tag>,
    },
    {
      title: 'Статус',
      dataIndex: 'is_active',
      width: 110,
      render: (v) => (v ? <Tag color="green">активен</Tag> : <Tag color="red">отключён</Tag>),
    },
    ...(isAdmin
      ? [
          {
            title: '',
            key: 'actions',
            width: 90,
            render: (_, row) => (
              <Space size={4}>
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  title="Изменить"
                  onClick={() => setModal({ open: true, employee: row })}
                />
                <Popconfirm
                  title="Удалить сотрудника?"
                  onConfirm={() => removeEmployee(row.id)}
                >
                  <Button size="small" danger icon={<DeleteOutlined />} title="Удалить" />
                </Popconfirm>
              </Space>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Сотрудники"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Сотрудники' }]}
        extra={
          isAdmin && (
            <Button
              icon={<CloudDownloadOutlined />}
              loading={syncing}
              onClick={syncFromAd}
              title="Загрузить сотрудников из Active Directory"
            >
              Загрузить из AD
            </Button>
          )
        }
      />

      <Space wrap style={{ marginBottom: 16, rowGap: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск: ФИО, логин, e-mail, отдел"
          style={{ width: 300 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Space size={6}>
          <Switch
            checked={activeOnly}
            onChange={(v) => updateParams({ active_only: v ? '1' : undefined, page: 1 })}
          />
          <span>Только активные</span>
        </Space>
        {isAdmin && (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setModal({ open: true, employee: null })}
          >
            Добавить сотрудника
          </Button>
        )}
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={reload} />
        </div>
      )}

      <Table
        rowKey="id"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={rows}
        onChange={(pag) =>
          updateParams({ page: String(pag.current), page_size: String(pag.pageSize) })
        }
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          showTotal: (t) => `Всего: ${t}`,
        }}
      />

      <EmployeeModal
        open={modal.open}
        employee={modal.employee}
        onClose={() => setModal({ open: false, employee: null })}
        onSaved={reload}
      />

      <EmployeeDrawer
        open={drawer.open}
        employee={drawer.employee}
        typeName={typeName}
        onClose={() => setDrawer({ open: false, employee: null })}
      />
    </>
  );
}

function EmployeeModal({ open, employee, onClose, onSaved }) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (employee) {
      form.setFieldsValue({
        full_name: employee.full_name,
        username: employee.username,
        email: employee.email,
        department: employee.department,
        position: employee.position,
        phone: employee.phone,
        manager: employee.manager,
        is_active: employee.is_active,
      });
    } else {
      form.setFieldsValue({ is_active: true });
    }
  }, [open, employee, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      if (employee) {
        await api(`/api/employees/${employee.id}`, { method: 'PATCH', body: values });
        message.success('Сотрудник обновлён');
      } else {
        await api('/api/employees', { method: 'POST', body: values });
        message.success('Сотрудник добавлен');
      }
      onSaved();
      onClose();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={employee ? `Сотрудник: ${employee.full_name}` : 'Новый сотрудник'}
      okText={employee ? 'Сохранить' : 'Добавить'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onClose}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="full_name"
          label="ФИО"
          rules={[{ required: true, message: 'Укажите ФИО' }]}
        >
          <Input maxLength={256} />
        </Form.Item>
        <Form.Item name="username" label="Логин (sAMAccountName)">
          <Input maxLength={128} autoComplete="off" placeholder="iivanov" />
        </Form.Item>
        <Form.Item name="email" label="E-mail">
          <Input maxLength={256} />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="department" label="Отдел" style={{ flex: 1 }}>
            <Input maxLength={256} />
          </Form.Item>
          <Form.Item name="position" label="Должность" style={{ flex: 1 }}>
            <Input maxLength={256} />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="phone" label="Телефон" style={{ flex: 1 }}>
            <Input maxLength={64} />
          </Form.Item>
          <Form.Item name="manager" label="Руководитель" style={{ flex: 1 }}>
            <Input maxLength={256} />
          </Form.Item>
        </Space>
        <Form.Item name="is_active" label="Активен" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function EmployeeDrawer({ open, employee, typeName, onClose }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !employee) return;
    setLoading(true);
    api(`/api/employees/${employee.id}/cis?page_size=100`)
      .then((d) => setRows(d.items))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [open, employee]);

  const columns = [
    {
      title: 'КЕ',
      dataIndex: 'name',
      render: (name, row) => <Link to={`/ci/${row.id}`}>{name}</Link>,
    },
    { title: 'Тип', dataIndex: 'ci_type_id', width: 150, render: typeName },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 150,
      render: (s) => {
        const meta = STATUS_META[s] || { label: s, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
  ];

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={720}
      title={employee ? `Сотрудник: ${employee.full_name}` : 'Сотрудник'}
    >
      {employee && (
        <Typography.Paragraph>
          <Typography.Text type="secondary">Отдел: </Typography.Text>
          {employee.department || '—'} <br />
          <Typography.Text type="secondary">Должность: </Typography.Text>
          {employee.position || '—'} <br />
          <Typography.Text type="secondary">E-mail: </Typography.Text>
          {employee.email || '—'} <br />
          <Typography.Text type="secondary">Телефон: </Typography.Text>
          {employee.phone || '—'}
        </Typography.Paragraph>
      )}
      <Typography.Title level={5}>Закреплённые КЕ ({rows.length})</Typography.Title>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
      />
    </Drawer>
  );
}
