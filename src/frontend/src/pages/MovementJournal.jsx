import { PrinterOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, DatePicker, Input, Space, Switch, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';
import { fmtDate, fmtDateTime, isoOrEmpty, parseISODate, toISODate } from '../lib/format';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];

export default function MovementJournal() {
  const navigate = useNavigate();

  // R1-3: единый URL-стейт вместо хенд-ролла updateParams (дубль Employees).
  // R0-2 (D2): даты в URL — только ISO (YYYY-MM-DD): бэкенд парсит `date`
  // строго по ISO (movements.py); мусор/старый формат = пусто (фильтр не применяется).
  const [st, setSt] = useQueryState({
    page: 1,
    page_size: 20,
    q: '',
    date_from: '',
    date_to: '',
    with_act_only: false,
  });
  useDocumentTitle('Журнал приёма-передачи');

  const page = st.page;
  const pageSize = st.page_size;
  const q = st.q;
  const dateFrom = isoOrEmpty(st.date_from);
  const dateTo = isoOrEmpty(st.date_to);
  const withActOnly = st.with_act_only;

  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);

  useEffect(() => {
    if (qDeb !== q) setSt({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  // R1-2: abort + seq-guard из useAsyncList.
  const { data, loading, error, reload } = useAsyncList(
    (signal) => {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
      });
      if (q) params.set('q', q);
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (withActOnly) params.set('with_act_only', 'true');
      return api(`/api/movements?${params}`, { signal });
    },
    [page, pageSize, q, dateFrom, dateTo, withActOnly],
    { initial: { items: [], total: 0 } },
  );
  const rows = data?.items ?? [];
  const total = data?.total ?? 0;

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
          title="Распечатать акт"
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
            setSt({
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
            aria-label="Только с номером акта"
            onChange={(v) => setSt({ with_act_only: v, page: 1 })}
          />
          <span>Только с номером акта</span>
        </Space>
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
        scroll={{ x: 1100 }}
        onChange={(pag) => setSt({ page: pag.current, page_size: pag.pageSize })}
        pagination={{
          current: page,
          pageSize,
          total,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
        }}
      />
    </>
  );
}
