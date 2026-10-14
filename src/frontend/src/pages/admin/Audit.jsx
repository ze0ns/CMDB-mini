import { Button, Input, InputNumber, Select, Space, Tag, Tooltip } from 'antd';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import DataTable from '../../components/DataTable';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDebouncedValue from '../../hooks/useDebouncedValue';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import useQueryState from '../../hooks/useQueryState';
import { fmtDateTimeSec } from '../../lib/format';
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

  useDocumentTitle('Журнал аудита');

  // P1-6: текстовые фильтры применяются с debounce 250 мс
  const [userInput, setUserInput] = useState(username || '');
  const [entityInput, setEntityInput] = useState(entity_type || '');
  const userDeb = useDebouncedValue(userInput);
  const entityDeb = useDebouncedValue(entityInput);
  useEffect(() => setUserInput(username || ''), [username]);
  useEffect(() => setEntityInput(entity_type || ''), [entity_type]);
  useEffect(() => {
    if (userDeb !== (username || '')) setQuery({ username: userDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userDeb]);
  useEffect(() => {
    if (entityDeb !== (entity_type || '')) setQuery({ entity_type: entityDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityDeb]);

  // R1-2: abort + seq-guard (быстрый набор фильтров отменяет предыдущие
  // запросы); R1-6 fix: retry — reload(), а не setQuery({page:1}) (no-op на стр.1).
  const { data, loading, error, reload } = useAsyncList(
    (signal) => {
      const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
      const filters = { action, username, entity_type, entity_id };
      Object.entries(filters).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
      });
      return api(`/api/audit?${params}`, { signal });
    },
    [action, username, entity_type, entity_id, page, pageSize],
    { initial: { items: [], total: 0 } },
  );
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;

  const columns = [
    {
      title: 'Время',
      dataIndex: 'created_at',
      width: 170,
      render: (v) => fmtDateTimeSec(v),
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

  const onTableChange = (pag) => {
    setQuery({ page: pag.current, page_size: pag.pageSize });
  };

  const resetFilters = () => {
    setUserInput('');
    setEntityInput('');
    setQuery({
      action: undefined,
      username: undefined,
      entity_type: undefined,
      entity_id: undefined,
      page: 1,
    });
  };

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
      <Space wrap style={{ marginBottom: 16, rowGap: 12 }}>
        <Select
          allowClear
          placeholder="Действие"
          style={{ width: 170 }}
          value={action}
          onChange={(v) => setQuery({ action: v || undefined, page: 1 })}
          options={ACTION_OPTIONS}
        />
        <Input
          allowClear
          placeholder="Пользователь"
          style={{ width: 150 }}
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
        />
        <Input
          allowClear
          placeholder="Объект: ci, license, user…"
          style={{ width: 180 }}
          value={entityInput}
          onChange={(e) => setEntityInput(e.target.value)}
        />
        <InputNumber
          min={1}
          placeholder="ID"
          style={{ width: 110 }}
          value={entity_id}
          onChange={(v) => setQuery({ entity_id: v ?? undefined, page: 1 })}
        />
        <Button onClick={resetFilters}>Сброс</Button>
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={reload} />
        </div>
      )}

      <DataTable
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1000 }}
        onChange={onTableChange}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
        }}
      />
    </>
  );
}