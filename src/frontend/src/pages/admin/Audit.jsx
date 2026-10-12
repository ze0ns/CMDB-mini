import { SearchOutlined } from '@ant-design/icons';
import { Button, Form, Input, InputNumber, Select, Table, Tag, Tooltip } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import useQueryState from '../../hooks/useQueryState';
import { ACTION_LABELS } from '../../status';

const ACTION_COLORS = {
  create: 'green',
  update: 'blue',
  delete: 'red',
  mapping: 'purple',
  login: 'gold',
  login_failed: 'volcano',
};

const ACTION_OPTIONS = Object.keys(ACTION_LABELS).map((value) => ({
  value,
  label: ACTION_LABELS[value],
}));

export default function Audit() {
  const [query, setQuery] = useQueryState({
    action: undefined,
    username: undefined,
    entity_type: undefined,
    entity_id: undefined,
    page: 1,
    page_size: 50,
  });
  const { action, username, entity_type, entity_id, page, page_size: pageSize } = query;

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useDocumentTitle('Журнал аудита');

  useEffect(() => {
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    const filters = { action, username, entity_type, entity_id };
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    });
    setLoading(true);
    setError(null);
    api(`/api/audit?${params}`)
      .then((d) => {
        setRows(d.items);
        setTotal(d.total);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [action, username, entity_type, entity_id, page, pageSize]);

  const applyFilters = (values) => {
    setQuery({
      action: values.action || undefined,
      username: values.username || undefined,
      entity_type: values.entity_type || undefined,
      entity_id: values.entity_id ?? undefined,
      page: 1,
    });
  };

  const columns = [
    {
      title: 'Время',
      dataIndex: 'created_at',
      width: 170,
      render: (v) => dayjs(v).format('DD.MM.YYYY HH:mm:ss'),
    },
    {
      title: 'Пользователь',
      dataIndex: 'username',
      width: 140,
      render: (v) => v || '—',
    },
    {
      title: 'Действие',
      dataIndex: 'action',
      width: 140,
      render: (a) => <Tag color={ACTION_COLORS[a]}>{ACTION_LABELS[a] || a}</Tag>,
    },
    {
      title: 'Объект',
      width: 170,
      render: (_, row) => (
        <span>
          {row.entity_type}
          {row.entity_id != null ? `#${row.entity_id}` : ''}
        </span>
      ),
    },
    {
      title: 'Поле',
      dataIndex: 'field_name',
      width: 150,
      render: (v) => v || '—',
    },
    {
      title: 'Старое → новое',
      render: (_, row) => {
        if (!row.old_value && !row.new_value) return '—';
        return (
          <Tooltip
            title={
              <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                {row.old_value ? `− ${row.old_value}` : null}
                {row.old_value && row.new_value ? <br /> : null}
                {row.new_value ? `+ ${row.new_value}` : null}
              </div>
            }
          >
            <span style={{ fontSize: 12 }}>
              {row.old_value ? <s>{row.old_value}</s> : null}
              {row.old_value && row.new_value ? ' → ' : null}
              {row.new_value}
            </span>
          </Tooltip>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        title="Журнал аудита"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Журнал аудита' },
        ]}
      />
      <Form
        layout="inline"
        style={{ marginBottom: 16, rowGap: 12 }}
        key={`${action}|${username}|${entity_type}|${entity_id}`}
        initialValues={{ action, username, entity_type, entity_id }}
        onFinish={applyFilters}
      >
        <Form.Item name="action" label="Действие">
          <Select allowClear placeholder="Все" style={{ width: 170 }} options={ACTION_OPTIONS} />
        </Form.Item>
        <Form.Item name="username" label="Пользователь">
          <Input allowClear placeholder="логин" style={{ width: 150 }} />
        </Form.Item>
        <Form.Item name="entity_type" label="Объект">
          <Input allowClear placeholder="ci, license, user…" style={{ width: 150 }} />
        </Form.Item>
        <Form.Item name="entity_id" label="ID">
          <InputNumber min={1} style={{ width: 110 }} />
        </Form.Item>
        <Form.Item>
          <Button type="primary" htmlType="submit" icon={<SearchOutlined />}>
            Найти
          </Button>
        </Form.Item>
        <Form.Item>
          <Button
            onClick={() =>
              setQuery({
                action: undefined,
                username: undefined,
                entity_type: undefined,
                entity_id: undefined,
                page: 1,
              })
            }
          >
            Сброс
          </Button>
        </Form.Item>
      </Form>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={() => setQuery({ page: 1 })} />
        </div>
      )}

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1000 }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: (t) => `Всего записей: ${t}`,
          onChange: (p, ps) => setQuery({ page: p, page_size: ps }),
        }}
      />
    </>
  );
}
