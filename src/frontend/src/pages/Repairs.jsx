import { DownloadOutlined } from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  DatePicker,
  Modal,
  Space,
  Typography,
} from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { downloadCsv } from '../utils/csv';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';

function fmtDateTime(v) {
  if (!v) return '—';
  return new Date(v).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
}

function fmtDate(v) {
  if (!v) return null;
  return new Date(`${v}T00:00:00`).toLocaleDateString('ru-RU');
}

export default function Repairs() {
  useDocumentTitle('Ремонты');
  const { message } = AntdApp.useApp();
  const { canWrite } = useAuth();
  const [exporting, setExporting] = useState(false);
  const [retFor, setRetFor] = useState(null); // строка отчёта для отметки возврата

  const { data, loading, error, reload } = useAsyncList(
    (signal) => api('/api/ci/report/repairs', { signal }),
    [],
    { initial: [] },
  );
  const rows = data ?? [];

  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadCsv('/api/ci/report/repairs', { format: 'csv' }, 'cmdb_repairs');
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };

  const columns = [
    {
      title: 'Техника',
      dataIndex: 'name',
      render: (v, r) => <Link to={`/ci/${r.id}`}>{v}</Link>,
    },
    { title: 'Тип', dataIndex: 'type', width: 160 },
    {
      title: 'Локация',
      dataIndex: 'location',
      render: (v) => v || <Typography.Text type="secondary">не указана</Typography.Text>,
    },
    { title: 'Ответственный', dataIndex: 'responsible', width: 160, render: (v) => v || '—' },
    { title: 'В ремонте с', dataIndex: 'entered_at', width: 170, render: fmtDateTime },
    {
      title: 'Дней',
      dataIndex: 'days_in_repair',
      width: 80,
      render: (v) => (v == null ? '—' : v),
    },
    {
      title: 'Комментарий',
      dataIndex: 'comment',
      render: (v) => v || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: 'Дата из ремонта',
      dataIndex: 'return_date',
      width: 150,
      render: (v) =>
        v ? (
          fmtDate(v)
        ) : (
          <Typography.Text type="secondary">не получена</Typography.Text>
        ),
    },
    canWrite && {
      title: 'Действия',
      key: 'actions',
      width: 150,
      render: (_, r) => (
        <Button size="small" onClick={() => setRetFor(r)} aria-label={`Отметить возврат ${r.name}`}>
          {r.return_date ? 'Изменить дату' : 'Отметить возврат'}
        </Button>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Ремонты"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Ремонты' }]}
        extra={
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportRows}>
            Экспорт CSV
          </Button>
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="id"
          columns={columns.filter(Boolean)}
          dataSource={rows}
          loading={loading}
          pagination={false}
          emptyText="Техника в ремонте отсутствует"
        />
      )}
      {retFor && (
        <ReturnModal row={retFor} onClose={() => setRetFor(null)} onDone={reload} />
      )}
    </>
  );
}

function ReturnModal({ row, onClose, onDone }) {
  const { message } = AntdApp.useApp();
  const [date, setDate] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!date) {
      message.warning('Выберите дату получения из ремонта');
      return;
    }
    setSaving(true);
    try {
      await api(`/api/ci/${row.id}/repair-return`, {
        method: 'POST',
        body: { date },
      });
      message.success('Дата получения из ремонта сохранена');
      onDone();
    } catch (e) {
      message.error(`Не удалось сохранить: ${e.message}`);
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      title={`Получение из ремонта: ${row.name}`}
      okText="Сохранить"
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Typography.Text type="secondary">
          В ремонте с {fmtDateTime(row.entered_at)}
          {row.comment ? ` · ${row.comment}` : ''}
        </Typography.Text>
        <DatePicker
          aria-label="Дата получения из ремонта"
          style={{ width: '100%' }}
          placeholder="Дата получения из ремонта"
          onChange={(_, ds) => setDate(ds || undefined)}
        />
      </Space>
    </Modal>
  );
}
