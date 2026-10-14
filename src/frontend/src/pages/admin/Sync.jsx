import {
  CloudDownloadOutlined,
  ImportOutlined,
  ReloadOutlined,
  SyncOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  List,
  Select,
  Space,
  Tag,
  Typography,
  Upload,
  App as AntdApp,
} from 'antd';
import { useState } from 'react';
import { api } from '../../api';
import DataTable from '../../components/DataTable';
import useAsyncList from '../../hooks/useAsyncList';
import { fmtDateTime, fmtDateTimeSec } from '../../lib/format';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { SYNC_STATUS_COLORS, SYNC_STATUS_LABELS } from '../../status';

// R4-5: человекочитаемое резюме результата синхронизации вместо JSON.stringify
const RESULT_FIELD_LABELS = {
  processed: 'обработано',
  created: 'создано',
  updated: 'обновлено',
  deleted: 'удалено',
  linked: 'связано КЕ',
  status: 'статус',
  message: 'сообщение',
};

function fmtSyncResult(result) {
  if (!result || typeof result !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(result)) {
    if (Array.isArray(v)) {
      if (k === 'errors' && v.length) parts.push(`ошибок: ${v.length}`);
      continue;
    }
    if (v === null || v === undefined || typeof v === 'object') continue;
    parts.push(`${RESULT_FIELD_LABELS[k] || k}: ${v}`);
  }
  return parts.join(', ');
}

const KIND_LABELS = {
  zabbix_hosts: 'Zabbix: узлы',
  zabbix_alarms: 'Zabbix: аварии',
  ad_workstations: 'AD: рабочие станции',
  ad_employees: 'AD: сотрудники',
  import_ci: 'Импорт: КЕ',
  import_software: 'Импорт: ПО',
};

const IMPORT_KINDS = [
  { value: 'ci', label: 'КЕ (name,type_code,status,description,managed_by,атрибуты…)' },
  { value: 'software', label: 'ПО (name,vendor,sw_type,version)' },
];

export default function Sync() {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const [running, setRunning] = useState(null);
  const [lastResult, setLastResult] = useState(null);

  // R1-2: abort + seq-guard из useAsyncList.
  const runsList = useAsyncList(
    (signal) => api('/api/admin/sync-runs?page_size=50', { signal }),
    [],
    { initial: { items: [] }, onError: (e) => message.error(e.message) },
  );
  const runs = runsList.data?.items ?? [];
  const loadRuns = runsList.reload;

  const notifList = useAsyncList(
    (signal) => api('/api/admin/notifications', { signal }),
    [],
    { initial: [] },
  );
  const notifications = notifList.data ?? [];
  const loadNotifications = notifList.reload;

  // импорт
  const [importKind, setImportKind] = useState('ci');
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);

  useDocumentTitle('Синхронизация');

  const trigger = async (kind, url, body) => {
    setRunning(kind);
    try {
      const result = await api(url, { method: 'POST', body });
      setLastResult({ kind, result, error: null });
      message.success('Синхронизация завершена');
      loadRuns();
    } catch (e) {
      setLastResult({ kind, result: null, error: e.message });
      message.error(e.message);
      loadRuns();
    } finally {
      setRunning(null);
    }
  };

  const doImport = async () => {
    if (!importFile) {
      message.warning('Выберите CSV-файл');
      return;
    }
    setImporting(true);
    try {
      const content = await importFile.text();
      const result = await api('/api/admin/import', {
        method: 'POST',
        body: { kind: importKind, content },
      });
      setImportResult(result);
      if (result.errors.length === 0) {
        message.success(
          `Импорт завершён: создано ${result.created}, обновлено ${result.updated}`,
        );
      } else {
        message.warning(`Импорт с ошибками: ${result.errors.length}`);
      }
      loadRuns();
    } catch (e) {
      message.error(e.message);
    } finally {
      setImporting(false);
    }
  };

  const markRead = async (id) => {
    try {
      await api(`/api/admin/notifications/${id}/read`, { method: 'POST' });
      loadNotifications();
    } catch (e) {
      message.error(e.message);
    }
  };

  const runColumns = [
    {
      title: 'Запуск',
      dataIndex: 'kind',
      width: 170,
      render: (k) => <Tag>{KIND_LABELS[k] || k}</Tag>,
    },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 110,
      render: (s) => (
        <Tag color={SYNC_STATUS_COLORS[s] || 'default'}>{SYNC_STATUS_LABELS[s] || s}</Tag>
      ),
    },
    {
      title: 'Начало',
      dataIndex: 'started_at',
      width: 160,
      render: (v) => fmtDateTimeSec(v),
    },
    {
      title: 'Завершение',
      dataIndex: 'finished_at',
      width: 160,
      render: (v) => fmtDateTimeSec(v),
    },
    {
      title: 'Обработано',
      dataIndex: 'processed',
      width: 110,
      align: 'right',
    },
    {
      title: 'Создано',
      dataIndex: 'created',
      width: 95,
      align: 'right',
    },
    {
      title: 'Обновлено',
      dataIndex: 'updated',
      width: 110,
      align: 'right',
    },
    {
      title: 'Сообщение',
      dataIndex: 'message',
      ellipsis: true,
      render: (v) => v || '—',
    },
  ];

  return (
    <>
      <PageHeader
        title="Синхронизация и импорт"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Синхронизация' },
        ]}
      />
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        <Card
          title="Ручные синхронизации"
        extra={
          <Button size="small" icon={<ReloadOutlined />} onClick={loadRuns}>
            Обновить журнал
          </Button>
        }
      >
        <Space wrap>
          <Button
            icon={<SyncOutlined />}
            loading={running === 'zabbix_hosts'}
            onClick={() =>
              trigger('zabbix_hosts', '/api/admin/integrations/zabbix/sync')
            }
          >
            Импорт узлов Zabbix
          </Button>
          <Button
            icon={<SyncOutlined />}
            loading={running === 'zabbix_alarms'}
            onClick={() =>
              trigger('zabbix_alarms', '/api/admin/integrations/zabbix/alarms')
            }
          >
            Опросить аварии Zabbix
          </Button>
          <Button
            icon={<CloudDownloadOutlined />}
            loading={running === 'ad_workstations'}
            onClick={() => trigger('ad_workstations', '/api/admin/integrations/ad/sync')}
          >
            Импорт рабочих станций из AD
          </Button>
          <Button
            icon={<TeamOutlined />}
            loading={running === 'ad_employees'}
            onClick={() =>
              trigger('ad_employees', '/api/admin/integrations/ad/sync-employees')
            }
          >
            Импорт сотрудников из AD
          </Button>
        </Space>
        {lastResult && (
          <Alert
            type={lastResult.error ? 'error' : 'success'}
            style={{ marginTop: 12 }}
            showIcon
            message={
              lastResult.error ||
              // R4-5: человекочитаемое резюме вместо дампа JSON
              `${KIND_LABELS[lastResult.kind] || lastResult.kind}: ${fmtSyncResult(lastResult.result)}`
            }
          />
        )}
      </Card>

      <Card title="Ручной импорт данных (CSV, ТЗ 6.5)">
        <Space wrap>
          <Select
            value={importKind}
            onChange={setImportKind}
            options={IMPORT_KINDS}
            style={{ minWidth: 420 }}
          />
          <Upload
            accept=".csv,text/csv"
            maxCount={1}
            beforeUpload={(file) => {
              setImportFile(file);
              return false;
            }}
            onRemove={() => setImportFile(null)}
          >
            <Button icon={<ImportOutlined />}>Выбрать файл…</Button>
          </Upload>
          <Button
            type="primary"
            loading={importing}
            disabled={!importFile}
            onClick={doImport}
          >
            Импортировать
          </Button>
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          CSV с UTF-8-заголовками. Для КЕ: name, type_code, status, description,
          managed_by + столбцы атрибутов (ip, os, …). Для ПО: name, vendor, sw_type
          (system|application), version. Существующие строки обновляются по name.
        </Typography.Paragraph>
        {importResult && (
          <Alert
            type={importResult.errors.length ? 'warning' : 'success'}
            style={{ marginTop: 12 }}
            showIcon
            message={`Обработано ${importResult.processed}, создано ${importResult.created}, обновлено ${importResult.updated}, ошибок ${importResult.errors.length}`}
            description={
              importResult.errors.length
                ? importResult.errors.join('; ')
                : undefined
            }
          />
        )}
      </Card>

      <Card title="Уведомления">
        <List
          size="small"
          dataSource={notifications}
          locale={{ emptyText: 'Уведомлений нет' }}
          renderItem={(n) => (
            <List.Item
              actions={[
                !n.is_read && (
                  <Button
                    key="read"
                    size="small"
                    onClick={() => markRead(n.id)}
                  >
                    Отметить прочитанным
                  </Button>
                ),
                <Typography.Text key="t" type="secondary">
                  {fmtDateTime(n.created_at)}
                </Typography.Text>,
              ].filter(Boolean)}
            >
              <List.Item.Meta
                title={
                  <Space>
                    {!n.is_read && <Tag color="blue">новое</Tag>}
                    <Tag>{KIND_LABELS[n.kind] || n.kind}</Tag>
                    {n.title}
                  </Space>
                }
                description={n.body}
              />
            </List.Item>
          )}
        />
      </Card>

      <Card title="Журнал синхронизаций">
        <DataTable
          size="small"
          rowKey="id"
          loading={runsList.loading}
          columns={runColumns}
          dataSource={runs}
          pagination={{ pageSize: 20 }}
        />
      </Card>
      </Space>
    </>
  );
}
