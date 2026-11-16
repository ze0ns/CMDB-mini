import { ReloadOutlined } from '@ant-design/icons';
import { Button, Checkbox, Input, Space, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import DataTable from '../../components/DataTable';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDebouncedValue from '../../hooks/useDebouncedValue';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import useQueryState from '../../hooks/useQueryState';
import { STATUS_META } from '../../status';
// Контроль выданных инвентарных номеров: все КЕ с inv/inv_no/inventory_no,
// дубликаты подсвечены. Через API дубликаты более невозможны (422) —
// таблица показывает и исторические (до включения контроля).
export default function InventoryIssued() {
  useDocumentTitle('Инвентарные номера');
  const [query, setQuery] = useQueryState({
    q: undefined,
    only_duplicates: undefined,
    page: 1,
    page_size: 50,
  });
  const { q, only_duplicates: onlyDups, page, page_size: pageSize } = query;

  const [qInput, setQInput] = useState(q || '');
  const qDeb = useDebouncedValue(qInput);
  useEffect(() => {
    if (qDeb !== (q || '')) setQuery({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const { data, loading, error, reload } = useAsyncList(
    (signal) => {
      const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
      if (q) params.set('q', q);
      if (onlyDups) params.set('only_duplicates', 'true');
      return api(`/api/admin/inventory/issued?${params}`, { signal });
    },
    [q, onlyDups, page, pageSize],
    { initial: { items: [], total: 0 } },
  );
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const dupCount = rows.filter((r) => r.duplicate).length;

  const columns = [
    {
      title: 'Инвентарный №',
      dataIndex: 'inv',
      width: 180,
      render: (v, row) => (
        <Space size={6}>
          <Typography.Text copyable={{ text: v }} code={row.duplicate}>
            {v}
          </Typography.Text>
          {row.duplicate && <Tag color="red">дубликат</Tag>}
        </Space>
      ),
      defaultSortOrder: 'ascend',
      sorter: (a, b) => a.inv.localeCompare(b.inv),
    },
    {
      title: 'КЕ',
      dataIndex: 'ci_name',
      render: (v, row) => (
        <a href={`/ci/${row.ci_id}`}>{v}</a>
      ),
    },
    { title: 'Тип', dataIndex: 'type_name', width: 140 },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 130,
      render: (v) => <Tag color={STATUS_META[v]?.color}>{STATUS_META[v]?.label || v}</Tag>,
    },
    {
      title: 'Локация',
      dataIndex: 'location',
      width: 180,
      render: (v) => v || '—',
    },
    {
      title: 'Ключ',
      dataIndex: 'inv_key',
      width: 110,
      render: (v) =>
        v === 'inv' ? <Tag>inv</Tag> : <Tag color="orange">{v} (историч.)</Tag>,
    },
  ];

  return (
    <>
      <PageHeader
        title="Инвентарные номера"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Инвентарные номера' },
        ]}
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => reload?.()}>
            Обновить
          </Button>
        }
      />
      <Space direction="vertical" size="small" style={{ width: '100%', marginBottom: 12 }}>
        <Space wrap>
          <Input.Search
            allowClear
            placeholder="Номер или имя КЕ"
            style={{ width: 260 }}
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            aria-label="Поиск по инвентарному номеру"
          />
          <Checkbox
            checked={!!onlyDups}
            onChange={(e) => setQuery({ only_duplicates: e.target.checked || undefined, page: 1 })}
          >
            Только дубликаты
          </Checkbox>
          {dupCount > 0 && (
            <Typography.Text type="danger">
              Дубликатов на странице: {dupCount}
            </Typography.Text>
          )}
        </Space>
        <Typography.Text type="secondary">
          Контроль выданных номеров: один номер не может числиться за двумя КЕ.
          Новые дубликаты API отклоняет (422); подсвечены исторические —
          исправьте вручную (оставьте номер у одной КЕ).
        </Typography.Text>
      </Space>

      {error ? (
        <ErrorState error={error} onRetry={() => reload?.()} />
      ) : (
        <DataTable
          rowKey="ci_id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={rows}
          rowClassName={(row) => (row.duplicate ? 'inv-duplicate-row' : '')}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            onChange: (p, ps) => setQuery({ page: p, page_size: ps }),
          }}
        />
      )}
    </>
  );
}
