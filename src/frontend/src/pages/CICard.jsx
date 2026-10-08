import { ArrowLeftOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Row,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { ACTION_LABELS, SEVERITY_META, STATUS_META } from '../status';

function fmtAttr(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export default function CICard() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [ci, setCi] = useState(null);
  const [types, setTypes] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    setCi(null);
    setError(null);
    api(`/api/ci/${id}`).then(setCi).catch((e) => setError(e.message));
    api('/api/ci/types').then(setTypes).catch(() => {});
  }, [id]);

  if (error) {
    return (
      <Alert
        type="error"
        message={`Не удалось загрузить карточку: ${error}`}
        action={<Button size="small" onClick={() => navigate('/ci')}>К реестру</Button>}
      />
    );
  }
  if (!ci) return <div className="center-block"><Spin size="large" /></div>;

  const statusMeta = STATUS_META[ci.status] || { label: ci.status, color: 'default' };
  const typeDef = types.find((t) => t.id === ci.ci_type_id);
  const defs = typeDef ? [...typeDef.attribute_defs].sort((a, b) => a.sort_order - b.sort_order) : [];
  const definedKeys = new Set(defs.map((d) => d.key));
  const extraAttrs = Object.keys(ci.attributes || {}).filter((k) => !definedKeys.has(k));

  const relColumns = [
    { title: 'Тип связи', dataIndex: 'rel_type', width: 170 },
    {
      title: 'Направление',
      dataIndex: 'direction',
      width: 130,
      render: (d) => (d === 'out' ? 'исходящая →' : '← входящая'),
    },
    {
      title: 'Связанная КЕ',
      render: (_, row) => (
        <Link to={`/ci/${row.ci.id}`}>
          {row.ci.name} <Tag>{row.ci.type_code}</Tag>
        </Link>
      ),
    },
  ];

  const swColumns = [
    { title: 'ПО', dataIndex: 'name' },
    { title: 'Производитель', dataIndex: 'vendor', width: 160, render: (v) => v || '—' },
    { title: 'Версия', dataIndex: 'version', width: 110, render: (v) => v || '—' },
    {
      title: 'Лицензия',
      width: 180,
      render: (_, row) => {
        if (!row.license_expires_at) return row.license_id ? <Tag>бессрочная</Tag> : '—';
        const days = dayjs(row.license_expires_at).diff(dayjs(), 'day');
        const color = days <= 0 ? 'red' : days <= 30 ? 'orange' : 'green';
        return (
          <Tag color={color}>
            до {dayjs(row.license_expires_at).format('DD.MM.YYYY')}
            {days <= 30 && days > 0 ? ` (${days} дн.)` : days <= 0 ? ' (истекла)' : ''}
          </Tag>
        );
      },
    },
  ];

  const alarmColumns = [
    {
      title: 'Уровень',
      dataIndex: 'severity',
      width: 110,
      render: (s) => {
        const meta = SEVERITY_META[s] || { label: s, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    { title: 'Заголовок', dataIndex: 'title' },
    {
      title: 'Начало',
      dataIndex: 'started_at',
      width: 150,
      render: (v) => dayjs(v).format('DD.MM.YYYY HH:mm'),
    },
    {
      title: 'Состояние',
      width: 130,
      render: (_, row) =>
        row.state === 'ok' ? (
          <Tag color="green">
            Разрешена{row.resolved_at ? ` ${dayjs(row.resolved_at).format('DD.MM.YYYY')}` : ''}
          </Tag>
        ) : (
          <Tag color="red">Проблема</Tag>
        ),
    },
  ];

  const historyColumns = [
    {
      title: 'Время',
      dataIndex: 'created_at',
      width: 160,
      render: (v) => dayjs(v).format('DD.MM.YYYY HH:mm:ss'),
    },
    { title: 'Пользователь', dataIndex: 'username', width: 140, render: (v) => v || '—' },
    {
      title: 'Действие',
      dataIndex: 'action',
      width: 130,
      render: (a) => <Tag>{ACTION_LABELS[a] || a}</Tag>,
    },
    { title: 'Поле', dataIndex: 'field_name', width: 140, render: (v) => v || '—' },
    {
      title: 'Значение',
      render: (_, row) => (
        <Typography.Text style={{ fontSize: 12 }}>
          {row.old_value ? <s>{row.old_value}</s> : null}
          {row.old_value ? ' → ' : null}
          {row.new_value}
        </Typography.Text>
      ),
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <Space>
        <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/ci')}>
          К реестру
        </Button>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {ci.name}
        </Typography.Title>
        <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
        <Tag>{ci.ci_type.name}</Tag>
      </Space>

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card title="Основная информация">
            <Descriptions column={1} size="small">
              <Descriptions.Item label="ID">{ci.id}</Descriptions.Item>
              <Descriptions.Item label="Описание">{ci.description || '—'}</Descriptions.Item>
              <Descriptions.Item label="Ответственный">{ci.managed_by || '—'}</Descriptions.Item>
              <Descriptions.Item label="Zabbix host ID">{ci.zabbix_host_id || '—'}</Descriptions.Item>
              <Descriptions.Item label="Создано">
                {dayjs(ci.created_at).format('DD.MM.YYYY HH:mm')}
              </Descriptions.Item>
              <Descriptions.Item label="Обновлено">
                {dayjs(ci.updated_at).format('DD.MM.YYYY HH:mm')}
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="Атрибуты">
            <Descriptions column={1} size="small">
              {defs.map((d) => (
                <Descriptions.Item key={d.key} label={d.label}>
                  {fmtAttr(ci.attributes?.[d.key])}
                </Descriptions.Item>
              ))}
              {extraAttrs.map((k) => (
                <Descriptions.Item key={k} label={k}>
                  {fmtAttr(ci.attributes[k])}
                </Descriptions.Item>
              ))}
              {defs.length === 0 && extraAttrs.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Атрибуты не заданы" />
              )}
            </Descriptions>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title={`Зависимости (${ci.relationships.length})`}>
            <Table
              size="small"
              rowKey="id"
              columns={relColumns}
              dataSource={ci.relationships}
              pagination={false}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Связей нет" /> }}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title={`Программное обеспечение (${ci.software.length})`}>
            <Table
              size="small"
              rowKey="software_id"
              columns={swColumns}
              dataSource={ci.software}
              pagination={false}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="ПО не установлено" /> }}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title={`Аварии Zabbix (${ci.alarms.length})`}>
            <Table
              size="small"
              rowKey="id"
              columns={alarmColumns}
              dataSource={ci.alarms}
              pagination={{ pageSize: 10 }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Аварий нет" /> }}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title={`История изменений (${ci.history.length})`}>
            <Table
              size="small"
              rowKey="id"
              columns={historyColumns}
              dataSource={ci.history}
              pagination={{ pageSize: 10 }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Нет записей" /> }}
            />
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
