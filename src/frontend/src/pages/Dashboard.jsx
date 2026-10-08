import { ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Progress,
  Row,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { SEVERITY_META, STATUS_META } from '../status';

function daysTag(days) {
  const color = days <= 7 ? 'red' : days <= 14 ? 'orange' : 'blue';
  return <Tag color={color}>{days} дн.</Tag>;
}

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => {
    setError(null);
    api('/api/dashboard').then(setData).catch((e) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  if (error) {
    return (
      <Alert
        type="error"
        message={`Не удалось загрузить дашборд: ${error}`}
        action={<Button size="small" onClick={load}>Повторить</Button>}
      />
    );
  }
  if (!data) return <div className="center-block"><Spin size="large" /></div>;

  const { ci_by_status: byStatus, ci_by_type: byType } = data;
  const statusMax = Math.max(1, ...Object.values(byStatus));

  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} md={8}>
        <Card title="Всего КЕ">
          <Statistic value={data.ci_total} />
          <div style={{ marginTop: 12 }}>
            {byType.map((t) => (
              <Tag key={t.code} style={{ margin: 4 }}>
                {t.name}: {t.count}
              </Tag>
            ))}
          </div>
        </Card>
      </Col>

      <Col xs={24} md={16}>
        <Card title="КЕ по статусам жизненного цикла">
          {Object.entries(byStatus).map(([code, count]) => {
            const meta = STATUS_META[code] || { label: code, hex: '#1677ff' };
            return (
              <div key={code} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ width: 150, flexShrink: 0 }}>{meta.label}</span>
                <Progress
                  percent={Math.round((count / statusMax) * 100)}
                  format={() => count}
                  strokeColor={meta.hex}
                  style={{ flex: 1, marginBottom: 2 }}
                />
              </div>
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
        <Card
          title="Zabbix: критичные алармы"
          extra={<Button size="small" icon={<ReloadOutlined />} onClick={load}>Обновить</Button>}
        >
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
  );
}
