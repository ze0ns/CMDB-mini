import { PrinterOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, DatePicker, Input, Space, Switch, Table, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { fmtDate, fmtDateTime, isoOrEmpty, parseISODate, toISODate } from '../lib/format';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export default function MovementJournal() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [refresh, setRefresh] = useState(0);

  useDocumentTitle('Журнал приёма-передачи');

  const page = Number(searchParams.get('page')) || 1;
  const pageSize = Number(searchParams.get('page_size')) || 20;
  const q = searchParams.get('q') || '';
  // R0-2 (D2): даты в URL — только ISO (YYYY-MM-DD): бэкенд парсит `date`
  // строго по ISO (movements.py), а «01.10.2026» давал 422 на любой диапазон.
  // Мусор/старый формат в URL = пусто (фильтр просто не применяется).
  const dateFrom = isoOrEmpty(searchParams.get('date_from'));
  const dateTo = isoOrEmpty(searchParams.get('date_to'));
  const withActOnly = searchParams.get('with_act_only') === '1';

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
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
    });
    if (q) params.set('q', q);
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);
    if (withActOnly) params.set('with_act_only', 'true');
    api(`/api/movements?${params}`)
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
  }, [page, pageSize, q, dateFrom, dateTo, withActOnly, refresh]);

  const rangeValue =
    dateFrom || dateTo ? [parseISODate(dateFrom), parseISODate(dateTo)] : null;

  const columns = [
    {
      title: 'Перемещение',
      dataIndex: 'created_at',
      width: 150,
      render: (v) => fmtDateTime(v),
    },
    {
      title: '№ акта',
      dataIndex: 'act_number',
      width: 110,
      render: (v) => v || <Typography.Text type="secondary">б/н</Typography.Text>,
    },
    {
      title: 'Дата акта',
      dataIndex: 'act_date',
      width: 110,
      render: (v) => fmtDate(v),
    },
    {
      title: 'КЕ',
      dataIndex: 'ci_name',
      render: (name, row) => <Link to={`/ci/${row.ci_id}`}>{name}</Link>,
    },
    {
      title: 'От кого',
      dataIndex: 'from_name',
      render: (v) => v || '— (не назначен)',
    },
    { title: 'Кому', dataIndex: 'to_name', render: (v) => v || '—' },
    {
      title: 'Кто выполнил',
      dataIndex: 'moved_by',
      width: 130,
      render: (v) => v || '—',
    },
    {
      title: 'Состояние / комплектность',
      dataIndex: 'condition',
      width: 200,
      render: (v) => v || '—',
    },
    {
      title: '',
      key: 'print',
      width: 110,
      render: (_, row) => (
        <Button
          size="small"
          icon={<PrinterOutlined />}
          onClick={() => navigate(`/ci/${row.ci_id}/act/${row.id}`)}
        >
          Печать
        </Button>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Журнал приёма-передачи"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Журнал приёма-передачи' }]}
      />

      <Space wrap style={{ marginBottom: 16, rowGap: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск: № акта, КЕ, ФИО"
          style={{ width: 280 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <DatePicker.RangePicker
          format="DD.MM.YYYY"
          placeholder={['Дата с', 'по']}
          value={rangeValue}
          onChange={(dates) =>
            updateParams({
              // в URL/на сервер — только ISO (R0-2/D2), показ — DD.MM.YYYY
              date_from: toISODate(dates?.[0]),
              date_to: toISODate(dates?.[1]),
              page: 1,
            })
          }
        />
        <Space size={6}>
          <Switch
            checked={withActOnly}
            onChange={(v) => updateParams({ with_act_only: v ? '1' : undefined, page: 1 })}
          />
          <span>Только с номером акта</span>
        </Space>
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={() => setRefresh((r) => r + 1)} />
        </div>
      )}

      <Table
        rowKey="id"
        size="middle"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1100 }}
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
    </>
  );
}
