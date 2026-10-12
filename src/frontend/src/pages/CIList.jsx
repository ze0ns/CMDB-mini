import { DownloadOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Input, Select, Space, Switch, Tag, message } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, apiAll } from '../api';
import { useAuth } from '../auth';
import CIFormModal from '../components/CIFormModal';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import GroupedTable from '../components/GroupedTable';
import PageHeader from '../components/PageHeader';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { STATUS_META } from '../status';
import { csvFilename, exportCsv } from '../utils/csv';
import { highlight } from '../utils/highlight';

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
  const [exporting, setExporting] = useState(false);

  useDocumentTitle('Реестр КЕ');

  const page = Number(searchParams.get('page')) || 1;
  const pageSize = Number(searchParams.get('page_size')) || 20;
  const q = searchParams.get('q') || '';
  const type = searchParams.get('type') || undefined;
  const status = searchParams.get('status') || undefined;
  const sort = searchParams.get('sort') || undefined;
  const order = searchParams.get('order') || 'asc';

  // P1-6: debounce-поиск (250 мс) без кнопки «Найти»
  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => {
    if (qDeb !== q) {
      updateParams({ q: qDeb || undefined, page: 1 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const updateParams = (patch) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      Object.entries(patch).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') next.delete(key);
        else next.set(key, String(value));
      });
      return next;
    });
  };

  useEffect(() => {
    api('/api/ci/types').then(setTypes).catch(() => setTypes([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const filters = { q, type, status, sort, order };
    Object.entries(filters).forEach(([k, v]) => {
      if (!v) delete filters[k];
    });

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
  }, [page, pageSize, q, type, status, sort, order, refresh, grouped]);

  const typeName = (id) => types.find((t) => t.id === id)?.name || `#${id}`;

  // P2-4: экспорт CSV — текущие фильтры (q/type/status), все страницы (cap 2000)
  const exportRows = async () => {
    setExporting(true);
    try {
      const filters = { q, type, status };
      Object.entries(filters).forEach(([k, v]) => {
        if (!v) delete filters[k];
      });
      const data = await apiAll('/api/ci', filters);
      const headers = ['ID', 'Имя', 'Тип', 'Статус', 'IP', 'ОС', 'Ответственный', 'Создано'];
      const rows = data.items.map((r) => [
        r.id,
        r.name,
        typeName(r.ci_type_id),
        (STATUS_META[r.status] || { label: r.status }).label,
        r.attributes?.ip ?? '',
        r.attributes?.os ?? '',
        r.managed_by ?? '',
        r.created_at ? dayjs(r.created_at).format('DD.MM.YYYY HH:mm') : '',
      ]);
      exportCsv(csvFilename('cmdb_ci'), headers, rows);
      if (data.truncated) {
        message.warning(
          `Экспортированы первые ${data.items.length} из ${data.total} записей`,
        );
      }
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };

  const sortOrderFor = (field) =>
    sort === field ? (order === 'asc' ? 'ascend' : 'descend') : null;

  const columns = [
    {
      title: 'Имя',
      dataIndex: 'name',
      sorter: true,
      sortOrder: sortOrderFor('name'),
      render: (name, row) => <Link to={`/ci/${row.id}`}>{highlight(name, q)}</Link>,
    },
    {
      title: 'Тип',
      dataIndex: 'ci_type_id',
      width: 170,
      sorter: true,
      sortOrder: sortOrderFor('ci_type_id'),
      render: typeName,
    },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 160,
      sorter: true,
      sortOrder: sortOrderFor('status'),
      render: (s) => {
        const meta = STATUS_META[s] || { label: s, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: 'IP',
      width: 150,
      render: (_, row) => highlight(row.attributes?.ip, q),
    },
    {
      title: 'ОС',
      render: (_, row) => highlight(row.attributes?.os, q),
    },
    {
      title: 'Ответственный',
      dataIndex: 'managed_by',
      width: 170,
      sorter: true,
      sortOrder: sortOrderFor('managed_by'),
      render: (v) => v || '—',
    },
  ];

  // P1-4: серверная сортировка — клик по заголовку перезаписывает sort/order в URL
  const onTableChange = (pag, _filters, sorter) => {
    const patch = { page: String(pag.current), page_size: String(pag.pageSize) };
    if (sorter && sorter.order && sorter.field != null) {
      patch.sort = sorter.field;
      patch.order = sorter.order === 'ascend' ? 'asc' : 'desc';
    } else {
      patch.sort = undefined;
      patch.order = undefined;
    }
    updateParams(patch);
  };

  const resetFilters = () => {
    setQInput('');
    updateParams({ q: undefined, type: undefined, status: undefined, page: 1 });
  };

  return (
    <>
      <PageHeader
        title="Реестр конфигурационных единиц"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Реестр КЕ' }]}
      />

      <Space wrap style={{ marginBottom: 16, rowGap: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск: имя, IP, ОС, описание"
          style={{ width: 260 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Select
          allowClear
          placeholder="Тип КЕ"
          style={{ width: 180 }}
          value={type}
          onChange={(v) => updateParams({ type: v || undefined, page: 1 })}
        >
          {types.map((t) => (
            <Select.Option key={t.code} value={t.code}>
              {t.name}
            </Select.Option>
          ))}
        </Select>
        <Select
          allowClear
          placeholder="Статус"
          style={{ width: 180 }}
          value={status}
          onChange={(v) => updateParams({ status: v || undefined, page: 1 })}
        >
          {Object.entries(STATUS_META).map(([value, meta]) => (
            <Select.Option key={value} value={value}>
              {meta.label}
            </Select.Option>
          ))}
        </Select>
        <Button onClick={resetFilters}>Сброс</Button>
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          onClick={exportRows}
          title="Выгрузить текущие фильтры в CSV (до 2000 записей)"
        >
          Экспорт CSV
        </Button>
        {canWrite && (
          <Button type="primary" ghost icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            Создать КЕ
          </Button>
        )}
      </Space>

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
          columns={columns
            .filter((c) => c.dataIndex !== 'ci_type_id')
            .map(({ sorter, sortOrder, ...plain }) => plain)}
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
        <DataTable
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          onChange={onTableChange}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
          }}
          onRow={(record) => ({
            style: { cursor: 'pointer' },
            onClick: () => navigate(`/ci/${record.id}`),
          })}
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