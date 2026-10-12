import { ReloadOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Col,
  Empty,
  Progress,
  Row,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { ASSET_CATEGORY_LABELS, ASSET_STATUS_META, SEVERITY_META } from '../status';

function daysTag(days) {
  const color = days <= 7 ? 'red' : days <= 14 ? 'orange' : 'blue';
  return <Tag color={color}>{days} дн.</Tag>;
}

// P2-2: авто-обновление дашборда (60 с) + метка «Обновлено в HH:MM:SS»
const AUTO_REFRESH_MS = 60_000;

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [auto, setAuto] = useState(true);

  useDocumentTitle('Дашборд');

  const load = useCallback(() => {
    setError(null);
    api('/api/dashboard')
      .then((d) => {
        setData(d);
        setUpdatedAt(dayjs());
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  // P2-2: интервал авто-обновления; останавливается при переходе со страницы
  useEffect(() => {
    if (!auto) return undefined;
    const timer = setInterval(load, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [auto, load]);

  if (error) {
    return (
      <ErrorState title="Не удалось загрузить дашборд" error={error} onRetry={load} />
    );
  }
  if (!data) return <div className="center-block"><Spin size="large" /></div>;

  const {
    asset_by_status: assetByStatus,
    asset_by_category: assetByCategory,
  } = data;
  const assetStatusMax = Math.max(1, ...Object.values(assetByStatus));

  return (
    <>
      <PageHeader
        title="Дашборд"
        extra={
          <Space size="middle" wrap>
            {updatedAt && (
              <Typography.Text type="secondary">
                Обновлено в {updatedAt.format('HH:mm:ss')}
              </Typography.Text>
            )}
            <Switch
              checked={auto}
              checkedChildren="авто"
              unCheckedChildren="вручную"
              onChange={setAuto}
              title="Авто-обновление каждые 60 секунд"
            />
            <Button size="small" icon={<ReloadOutlined />} onClick={load}>
              Обновить
            </Button>
          </Space>
        }
      />
      <Row gutter={[16, 16]}>
      <Col xs={24} md={8}>
        <Card title="Всего ИТ-активов">
          <Link to="/it-assets" title="Перейти к реестру ИТ-активов">
            <Statistic value={data.asset_total} style={{ cursor: 'pointer' }} />
          </Link>
          <div style={{ marginTop: 12 }}>
            {assetByCategory.map((c) => (
              <Link
                key={c.category}
                to={`/it-assets?category=${c.category}`}
                title="Показать активы этой категории"
              >
                <Tag style={{ margin: 4 }}>
                  {ASSET_CATEGORY_LABELS[c.category] || c.category}: {c.count}
                </Tag>
              </Link>
            ))}
          </div>
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
            КЕ в реестре: {data.ci_total}
          </Typography.Text>
        </Card>
      </Col>

      <Col xs={24} md={16}>
        <Card title="ИТ-активы по статусам жизненного цикла">
          {Object.entries(assetByStatus).map(([code, count]) => {
            const meta = ASSET_STATUS_META[code] || { label: code, hex: '#1677ff' };
            return (
              <Link
                key={code}
                to={`/it-assets?status=${code}`}
                title={`Показать активы: ${meta.label}`}
                style={{ display: 'block' }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '2px 4px',
                    borderRadius: 6,
                  }}
                >
                  <span style={{ width: 150, flexShrink: 0 }}>{meta.label}</span>
                  <Progress
                    percent={Math.round((count / assetStatusMax) * 100)}
                    format={() => count}
                    strokeColor={meta.hex}
                    style={{ flex: 1, marginBottom: 2 }}
                  />
                </div>
              </Link>
            );
          })}
        </Card>
      </Col>

      <Col xs={24} md={12}>
        <Card title={`Проблемы с лицензиями (горизонт ${data.license_alerts.warning_days} дн.)`}>
          <Typography.Text strong>Истекающие</Typography.Text>
          <Table
            size="small"
            rowKey="license_id"
            style={{ marginTop: 8, marginBottom: 16 }}
            dataSource={data.license_alerts.expiring}
            pagination={false}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Нет истекающих" /> }}
            columns={[
              { title: 'ПО', dataIndex: 'software' },
              { title: 'Истекает', dataIndex: 'expires_at', render: (v) => dayjs(v).format('DD.MM.YYYY') },
              { title: 'Осталось', dataIndex: 'days_left', render: daysTag },
            ]}
          />
          <Typography.Text strong>Дефицит (превышена утилизация)</Typography.Text>
          <Table
            size="small"
            rowKey="license_id"
            style={{ marginTop: 8 }}
            dataSource={data.license_alerts.deficit}
            pagination={false}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Дефицита нет" /> }}
            columns={[
              { title: 'ПО', dataIndex: 'software' },
              { title: 'Куплено', dataIndex: 'purchased', width: 90 },
              { title: 'Назначено', dataIndex: 'assigned', width: 100 },
              { title: 'Нехватка', dataIndex: 'shortage', width: 100, render: (v) => <Tag color="red">{v}</Tag> },
            ]}
          />
        </Card>
      </Col>

      <Col xs={24} md={12}>
        <Card title="Zabbix: критичные алармы">
          <Table
            size="small"
            rowKey="id"
            dataSource={data.critical_alarms}
            pagination={false}
            locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Критичных алармов нет" /> }}
            columns={[
              {
                title: 'Уровень',
                dataIndex: 'severity',
                width: 110,
                render: (s) => {
                  const meta = SEVERITY_META[s] || { label: s, color: 'default' };
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                },
              },
              {
                title: 'КЕ',
                dataIndex: 'ci_name',
                width: 160,
                render: (name, row) =>
                  row.ci_id ? <Link to={`/ci/${row.ci_id}`}>{name || row.ci_id}</Link> : name,
              },
              { title: 'Описание', dataIndex: 'title' },
              {
                title: 'Начало',
                dataIndex: 'started_at',
                width: 150,
                render: (v) => dayjs(v).format('DD.MM.YYYY HH:mm'),
              },
            ]}
          />
        </Card>
      </Col>
      </Row>
    </>
  );
}
