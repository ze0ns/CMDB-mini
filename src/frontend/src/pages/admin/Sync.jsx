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
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { SYNC_STATUS_COLORS } from '../../status';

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
  const [runs, setRuns] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [running, setRunning] = useState(null);
  const [lastResult, setLastResult] = useState(null);

  // импорт
  const [importKind, setImportKind] = useState('ci');
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);

  const loadRuns = useCallback(() => {
    setLoadingRuns(true);
    api('/api/admin/sync-runs?page_size=50')
      .then((d) => setRuns(d.items))
      .catch((e) => message.error(e.message))
      .finally(() => setLoadingRuns(false));
  }, []);

  const loadNotifications = useCallback(() => {
    api('/api/admin/notifications')
      .then(setNotifications)
      .catch(() => setNotifications([]));
  }, []);

  useEffect(() => {
    loadRuns();
    loadNotifications();
  }, [loadRuns, loadNotifications]);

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
      render: (s) => <Tag color={SYNC_STATUS_COLORS[s] || 'default'}>{s}</Tag>,
    },
    {
      title: 'Начало',
      dataIndex: 'started_at',
      width: 160,
      render: (v) => (v ? dayjs(v).format('DD.MM.YYYY HH:mm:ss') : '—'),
    },
    {
      title: 'Завершение',
      dataIndex: 'finished_at',
      width: 160,
      render: (v) => (v ? dayjs(v).format('DD.MM.YYYY HH:mm:ss') : '—'),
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
              `${KIND_LABELS[lastResult.kind] || lastResult.kind}: ${JSON.stringify(lastResult.result)}`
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
                  {dayjs(n.created_at).format('DD.MM.YYYY HH:mm')}
                </Typography.Text>,
              ].filter(Boolean)}
            >
              <List.Item.Meta
                title={
                  <Space>
                    {!n.is_read && <Tag color="blue">новое</Tag>}
                    <Tag>{n.kind}</Tag>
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
        <Table
          size="small"
          rowKey="id"
          loading={loadingRuns}
          columns={runColumns}
          dataSource={runs}
          pagination={{ pageSize: 20, showTotal: (t) => `Всего: ${t}` }}
        />
      </Card>
      </Space>
    </>
  );
}
