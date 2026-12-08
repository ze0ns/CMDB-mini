// IntegrationTokensCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { DeleteOutlined, PlusOutlined, SyncOutlined } from '@ant-design/icons';
import { Alert, App as AntdApp, Button, Card, Checkbox, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { useState } from 'react';
import { api } from '../../../api';
import DataTable from '../../../components/DataTable';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { fmtDateTime } from '../../../lib/format';

const TOKEN_FIELDS = [
  { value: 'id', label: 'id' },
  { value: 'name', label: 'Имя' },
  { value: 'type', label: 'Тип' },
  { value: 'status', label: 'Статус' },
  { value: 'managed_by', label: 'Ответственный' },
  { value: 'inv', label: 'Инвентарный №' },
  { value: 'location', label: 'Локация' },
  { value: 'ip', label: 'IP-адрес (ПДн)' },
];

const DEFAULT_TOKEN_FIELDS = TOKEN_FIELDS.map((o) => o.value).filter((v) => v !== 'ip');

export function expiryCell(expiresAt, row) {
  if (row?.grace_until) {
    return <Tag color="blue">grace до {fmtDateTime(row.grace_until)}</Tag>;
  }
  if (!expiresAt) return <Tag>без срока</Tag>;
  const days = dayjs(expiresAt).diff(dayjs(), 'day');
  const base = fmtDateTime(expiresAt);
  if (days < 0) return <Tag color="red">{base} · истёк</Tag>;
  if (days <= 7) return <Tag color="orange">{base} · через {days} дн.</Tag>;
  return <Tag color="green">{base}</Tag>;
}

export function IntegrationTokensCard() {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [open, setOpen] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState(null);
  const [busyJti, setBusyJti] = useState(null);
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api('/api/admin/integration-token', { signal }),
    [],
  );

  const items = data?.items ?? [];
  const maxTokens = data?.max_tokens ?? 5;

  const openCreate = () => {
    form.setFieldsValue({
      label: 'Интеграция: список КЕ',
      ttl_days: 30,
      scopes: ['ci:read'],
      fields: DEFAULT_TOKEN_FIELDS,
    });
    setOpen(true);
  };

  const onCreate = async (values) => {
    setIssuing(true);
    try {
      const created = await api('/api/admin/integration-token', {
        method: 'POST',
        body: values,
      });
      setOpen(false);
      setIssued(created); // полный JWT — единожды
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setIssuing(false);
    }
  };

  const revoke = async (jti) => {
    setBusyJti(jti);
    try {
      await api(`/api/admin/integration-token/${jti}`, { method: 'DELETE' });
      message.success('Токен отозван');
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setBusyJti(null);
    }
  };

  const rotate = async (jti) => {
    setBusyJti(jti);
    try {
      const created = await api(`/api/admin/integration-token/${jti}/rotate`, {
        method: 'POST',
      });
      setIssued(created);
      message.success('Токен ротирован: старый работает до истечения срока');
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setBusyJti(null);
    }
  };

  const columns = [
    {
      title: 'Назначение',
      dataIndex: 'label',
      key: 'label',
      render: (v) => v || '—',
    },
    {
      title: 'Выпущен',
      dataIndex: 'created_at',
      key: 'created_at',
      render: (v) => fmtDateTime(v),
    },
    {
      title: 'Срок',
      dataIndex: 'expires_at',
      key: 'expires_at',
      render: (v, row) => expiryCell(v, row),
    },
    {
      title: 'Использован',
      dataIndex: 'last_used_at',
      key: 'last_used_at',
      render: (v) => (v ? fmtDateTime(v) : '—'),
    },
    {
      title: 'Права',
      dataIndex: 'scopes',
      key: 'scopes',
      render: (scopes) => (scopes ?? []).map((s) => <Tag key={s}>{s}</Tag>),
    },
    {
      title: 'Отпечаток',
      dataIndex: 'sha_prefix',
      key: 'sha_prefix',
      render: (v) => (v ? <Typography.Text code>{v}…</Typography.Text> : '—'),
    },
    {
      title: '',
      key: 'actions',
      render: (_, row) => (
        <Space wrap>
          <Popconfirm
            title="Ротировать токен?"
            description="Новый токен будет показан один раз; старый продолжит работать до своего срока."
            okText="Ротировать"
            cancelText="Отмена"
            onConfirm={() => rotate(row.jti)}
            disabled={!!row.grace_until}
          >
            <Button
              size="small"
              icon={<SyncOutlined />}
              loading={busyJti === row.jti}
              disabled={!!row.grace_until}
            >
              Ротировать
            </Button>
          </Popconfirm>
          <Popconfirm
            title="Отозвать токен?"
            description="Следующий запрос с этим токеном получит 401."
            okText="Отозвать"
            okButtonProps={{ danger: true }}
            cancelText="Отмена"
            onConfirm={() => revoke(row.jti)}
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={busyJti === row.jti}
            >
              Отозвать
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const curlExample = issued
    ? `curl -H "Authorization: Bearer ${issued.token}" \\\n  "https://<портал>/api/integration/v1/cis?managed_by=Иванов%20И.%20И."`
    : '';

  return (
    <Card
      title={
        <Space size={8}>
          Токены доступа к списку КЕ
          <Tag>
            {items.length}/{maxTokens}
          </Tag>
        </Space>
      }
      extra={
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={openCreate}
          disabled={items.length >= maxTokens}
        >
          Выпустить токен
        </Button>
      }
      loading={loading}
      style={{ marginTop: 16 }}
    >
      <Typography.Paragraph type="secondary">
        Сервисные JWT для внешних систем: <Typography.Text code>GET
        /api/integration/v1/cis</Typography.Text> — КЕ по ответственному.
        Полный токен показывается один раз и на сервере не хранится (только
        sha256); отзыв действует сразу. Не более {maxTokens} активных токенов.
      </Typography.Paragraph>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="jti"
          columns={columns}
          dataSource={items}
          pagination={false}
          emptyText="Активных токенов нет"
        />
      )}

      <Modal
        title="Выпуск сервисного токена"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={issuing}
        okText="Выпустить"
        cancelText="Отмена"
        destroyOnHidden
      >
        <Form form={form} layout="vertical" onFinish={onCreate} preserve={false}>
          <Form.Item
            name="label"
            label="Назначение"
            rules={[{ required: true, message: 'Укажите назначение токена' }]}
          >
            <Input id="integration-token-label" maxLength={128} />
          </Form.Item>
          <Form.Item
            name="ttl_days"
            label="Срок действия, дней"
            rules={[{ required: true, message: 'Укажите срок' }]}
          >
            <InputNumber id="integration-token-ttl" min={1} max={365} style={{ width: 160 }} />
          </Form.Item>
          <Form.Item name="scopes" label="Права">
            <Select
              id="integration-token-scopes"
              mode="multiple"
              options={[{ value: 'ci:read', label: 'ci:read — чтение списка КЕ' }]}
            />
          </Form.Item>
          <Form.Item
            name="fields"
            label="Поля ответа"
            extra="IP-адрес — персональные данные; по умолчанию выключен"
          >
            <Checkbox.Group id="integration-token-fields" options={TOKEN_FIELDS} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="Токен выпущен"
        open={!!issued}
        onCancel={() => setIssued(null)}
        footer={
          <Button type="primary" onClick={() => setIssued(null)}>
            Готово
          </Button>
        }
        width={720}
      >
        {issued && (
          <>
            <Alert
              type="warning"
              showIcon
              message="Скопируйте токен сейчас"
              description="Полный JWT показывается один раз и на сервере не хранится (только sha256)."
              style={{ marginBottom: 12 }}
            />
            <Typography.Paragraph
              copyable={{ text: issued.token }}
              code
              style={{ wordBreak: 'break-all' }}
            >
              {issued.token}
            </Typography.Paragraph>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 4 }}>
              Пример запроса:
            </Typography.Paragraph>
            <Typography.Paragraph
              copyable={{ text: curlExample }}
              code
              style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
            >
              {curlExample}
            </Typography.Paragraph>
          </>
        )}
      </Modal>
    </Card>
  );
}