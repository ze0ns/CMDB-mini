import {
  CloudDownloadOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  PrinterOutlined,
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
  Tag,
  Typography,
  App as AntdApp,
} from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useDirtyClose from '../hooks/useDirtyClose';
import useQueryState from '../hooks/useQueryState';
import { activatable } from '../utils/a11y';
import { STATUS_META } from '../status';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export default function Employees() {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const { isAdmin } = useAuth();

  // R1-3: URL — единственный источник состояния фильтров/страницы;
  // drawer и модалка тоже живут в URL (переоткрываются после «назад»).
  const [st, setSt] = useQueryState({
    page: 1,
    page_size: 20,
    q: '',
    active_only: false,
    emp_id: undefined, // ?emp_id= — открытый drawer сотрудника
    edit_id: undefined, // ?edit_id= — модалка правки; ?new=1 — создания
    new: undefined,
  });
  useDocumentTitle('Сотрудники');

  const page = st.page;
  const pageSize = st.page_size;
  const q = st.q;
  const activeOnly = st.active_only;

  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);

  useEffect(() => {
    if (qDeb !== q) setSt({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const typesList = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  const types = typesList.data ?? [];

  // R1-2: abort + seq-guard из useAsyncList (вместо самописного cancelled).
  const { data, loading, error, reload } = useAsyncList(
    (signal) => {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (q) params.set('q', q);
      if (activeOnly) params.set('active_only', 'true');
      return api(`/api/employees?${params}`, { signal });
    },
    [page, pageSize, q, activeOnly],
    { initial: { items: [], total: 0 } },
  );
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;

  const typeName = (id) => types.find((t) => t.id === id)?.name || `#${id}`;

  const drawerEmployee = st.emp_id
    ? rows.find((r) => r.id === Number(st.emp_id)) || null
    : null;
  const editEmployee = st.edit_id
    ? rows.find((r) => r.id === Number(st.edit_id)) || null
    : null;
  const modalOpen = Boolean(st.edit_id || st.new);

  const [syncing, setSyncing] = useState(false);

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
      if (String(id) === st.emp_id) setSt({ emp_id: undefined });
      if (String(id) === st.edit_id) setSt({ edit_id: undefined });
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
        // R4-1: Tab + Enter; onClick — мышь (его потеря в R4-1 ломала клик)
        <Typography.Link
          onClick={() => setSt({ emp_id: row.id })}
          {...activatable(() => setSt({ emp_id: row.id }), `Открыть карточку сотрудника: ${name}`, 'link')}
        >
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
        <Typography.Link
          onClick={() => setSt({ emp_id: row.id })}
          {...activatable(() => setSt({ emp_id: row.id }), `КЕ сотрудника: ${row.full_name}`, 'link')}
        >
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
                  aria-label="Изменить сотрудника"
                  onClick={() => setSt({ edit_id: row.id })}
                />
                <Popconfirm title="Удалить сотрудника?" onConfirm={() => removeEmployee(row.id)}>
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    title="Удалить"
                    aria-label="Удалить сотрудника"
                  />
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
            aria-label="Только активные"
            onChange={(v) => setSt({ active_only: v, page: 1 })}
          />
          <span>Только активные</span>
        </Space>
        {isAdmin && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setSt({ new: '1' })}>
            Добавить сотрудника
          </Button>
        )}
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={reload} />
        </div>
      )}

      <DataTable
        columns={columns}
        dataSource={rows}
        loading={loading}
        onChange={(pag) => setSt({ page: pag.current, page_size: pag.pageSize })}
        pagination={{
          current: page,
          pageSize,
          total,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
        }}
      />

      <EmployeeModal
        open={modalOpen}
        employee={editEmployee}
        onClose={() => setSt({ edit_id: undefined, new: undefined })}
        onSaved={reload}
      />

      <EmployeeDrawer
        open={Boolean(st.emp_id)}
        employee={drawerEmployee}
        typeName={typeName}
        onClose={() => setSt({ emp_id: undefined })}
      />
    </>
  );
}

function EmployeeModal({ open, employee, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4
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
      onCancel={() => requestClose(onClose)}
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
        <Form.Item name="email" label="E-mail" rules={[{ type: 'email', message: 'Некорректный e-mail' }]}>
          <Input type="email" maxLength={256} />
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
  // R1-2: загрузка КЕ сотрудника через useAsyncList. Guard внутри fetcher'а:
  // при закрытом drawer запрос не идёт (employee там null).
  const { data, loading } = useAsyncList(
    (signal) =>
      open && employee
        ? api(`/api/employees/${employee.id}/cis?page_size=100`, { signal })
        : Promise.resolve({ items: [] }),
    [open, employee?.id],
    { initial: { items: [] } },
  );
  const rows = data?.items ?? [];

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
      extra={
        employee ? (
          // Печатная ведомость всех КЕ, где сотрудник — ответственный
          <Link to={`/employees/${employee.id}/report`}>
            <Button icon={<PrinterOutlined />}>Печать ведомости</Button>
          </Link>
        ) : null
      }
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
      <DataTable columns={columns} dataSource={rows} loading={loading} pagination={false} size="small" />
    </Drawer>
  );
}
