import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Form, Input, Select, Table, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import CIFormModal from '../components/CIFormModal';
import { STATUS_META } from '../status';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export default function CIList() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  const [types, setTypes] = useState([]);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const page = Number(searchParams.get('page')) || 1;
  const pageSize = Number(searchParams.get('page_size')) || 20;
  const q = searchParams.get('q') || '';
  const type = searchParams.get('type') || undefined;
  const status = searchParams.get('status') || undefined;

  useEffect(() => {
    api('/api/ci/types').then(setTypes).catch(() => setTypes([]));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (q) params.set('q', q);
    if (type) params.set('type', type);
    if (status) params.set('status', status);

    setLoading(true);
    setError(null);
    api(`/api/ci?${params}`)
      .then((d) => {
        setRows(d.items);
        setTotal(d.total);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [page, pageSize, q, type, status, refresh]);

  const typeName = (id) => types.find((t) => t.id === id)?.name || `#${id}`;

  const applyFilters = (values) => {
    const next = { page: '1', page_size: String(pageSize) };
    if (values.q) next.q = values.q;
    if (values.type) next.type = values.type;
    if (values.status) next.status = values.status;
    setSearchParams(next);
  };

  const columns = [
    {
      title: 'Имя',
      dataIndex: 'name',
      render: (name, row) => <Link to={`/ci/${row.id}`}>{name}</Link>,
    },
    { title: 'Тип', dataIndex: 'ci_type_id', width: 170, render: typeName },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 160,
      render: (s) => {
        const meta = STATUS_META[s] || { label: s, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: 'IP',
      width: 150,
      render: (_, row) => row.attributes?.ip || '—',
    },
    {
      title: 'ОС',
      render: (_, row) => row.attributes?.os || '—',
    },
    {
      title: 'Ответственный',
      dataIndex: 'managed_by',
      width: 170,
      render: (v) => v || '—',
    },
  ];

  return (
    <>
      <Form
        layout="inline"
        style={{ marginBottom: 16, rowGap: 12 }}
        key={searchParams.toString()}
        initialValues={{ q, type, status }}
        onFinish={applyFilters}
      >
        <Form.Item name="q">
          <Input
            allowClear
            placeholder="Поиск: имя, IP, ОС, описание"
            style={{ width: 260 }}
            prefix={<SearchOutlined />}
          />
        </Form.Item>
        <Form.Item name="type">
          <Select allowClear placeholder="Тип КЕ" style={{ width: 180 }}>
            {types.map((t) => (
              <Select.Option key={t.code} value={t.code}>
                {t.name}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item name="status">
          <Select allowClear placeholder="Статус" style={{ width: 180 }}>
            {Object.entries(STATUS_META).map(([value, meta]) => (
              <Select.Option key={value} value={value}>
                {meta.label}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>
        <Form.Item>
          <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
            Найти
          </Button>
        </Form.Item>
        <Form.Item>
          <Button onClick={() => setSearchParams({ page: '1', page_size: String(pageSize) })}>
            Сброс
          </Button>
        </Form.Item>
        {canWrite && (
          <Form.Item>
            <Button type="primary" ghost icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              Создать КЕ
            </Button>
          </Form.Item>
        )}
      </Form>

      {error && <div style={{ color: '#cf1322', marginBottom: 12 }}>Ошибка: {error}</div>}

      <Table
        rowKey="id"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={rows}
        onRow={(record) => ({
          style: { cursor: 'pointer' },
          onClick: () => navigate(`/ci/${record.id}`),
        })}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          showTotal: (t) => `Всего: ${t}`,
          onChange: (p, ps) =>
            setSearchParams({
              ...Object.fromEntries(searchParams),
              page: String(p),
              page_size: String(ps),
            }),
        }}
      />

      <CIFormModal
        open={createOpen}
        ci={null}
        types={types}
        onClose={() => setCreateOpen(false)}
        onSaved={() => setRefresh((r) => r + 1)}
      />
    </>
  );
}
