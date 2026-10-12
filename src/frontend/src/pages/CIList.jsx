import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Form, Input, Select, Space, Switch, Table, Tag, message } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, apiAll } from '../api';
import { useAuth } from '../auth';
import CIFormModal from '../components/CIFormModal';
import ErrorState from '../components/ErrorState';
import GroupedTable from '../components/GroupedTable';
import PageHeader from '../components/PageHeader';
import useDocumentTitle from '../hooks/useDocumentTitle';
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
  const [grouped, setGrouped] = useState(false);

  useDocumentTitle('Реестр КЕ');

  const page = Number(searchParams.get('page')) || 1;
  const pageSize = Number(searchParams.get('page_size')) || 20;
  const q = searchParams.get('q') || '';
  const type = searchParams.get('type') || undefined;
  const status = searchParams.get('status') || undefined;

  useEffect(() => {
    api('/api/ci/types').then(setTypes).catch(() => setTypes([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const filters = {};
    if (q) filters.q = q;
    if (type) filters.type = type;
    if (status) filters.status = status;

    const request = grouped
      ? apiAll('/api/ci', filters)
      : api(
          `/api/ci?${new URLSearchParams({
            page: String(page),
            page_size: String(pageSize),
            ...filters,
          })}`,
        );

    request
      .then((d) => {
        if (cancelled) return;
        setRows(d.items);
        setTotal(d.total);
        if (d.truncated) {
          message.warning(`Показаны первые ${d.items.length} из ${d.total} записей`);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [page, pageSize, q, type, status, refresh, grouped]);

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
      <PageHeader
        title="Реестр конфигурационных единиц"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Реестр КЕ' }]}
      />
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

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={() => setRefresh((r) => r + 1)} />
        </div>
      )}

      <div style={{ marginBottom: 12 }}>
        <Space>
          <Switch checked={grouped} onChange={setGrouped} />
          <span>Группировать по типу</span>
        </Space>
      </div>

      {grouped ? (
        <GroupedTable
          loading={loading}
          columns={columns.filter((c) => c.dataIndex !== 'ci_type_id')}
          rows={rows}
          groupKey={(r) => r.ci_type_id}
          groupLabel={(k) => typeName(k)}
          groupOrder={types.map((t) => t.id)}
          onRow={(record) => ({
            style: { cursor: 'pointer' },
            onClick: () => navigate(`/ci/${record.id}`),
          })}
        />
      ) : (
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
      )}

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
