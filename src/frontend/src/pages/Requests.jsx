import {
  DeleteOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';
import { cartColorMeta } from '../cartStatuses';

// Подписи статусов — с сервера (/api/requests/statuses), цвета — здесь.
const REQ_STATUS_COLOR = {
  draft: 'blue',
  ordered: 'gold',
  received: 'green',
  cancelled: 'default',
};

function StatusTag({ status, labels }) {
  return (
    <Tag color={REQ_STATUS_COLOR[status] || 'default'}>
      {labels?.[status] || status}
    </Tag>
  );
}

function itemsSummary(items) {
  return items
    .map((i) => `${i.model} × ${i.qty}${i.received_qty ? ` (принято ${i.received_qty})` : ''}`)
    .join(' · ');
}

// ---------------------------------------------------------------------------
// Позиции заявки: редактор в модалке создания/правки (draft)
// ---------------------------------------------------------------------------
function ItemsEditor({ models, value, onChange }) {
  const patch = (idx, part) => onChange((value || []).map((v, i) => (i === idx ? { ...v, ...part } : v)));
  return (
    <div>
      {(value || []).map((row, idx) => (
        <Space key={idx} style={{ display: 'flex', marginBottom: 8 }} align="start">
          <Select
            showSearch
            optionFilterProp="label"
            style={{ width: 280 }}
            placeholder="Модель картриджа"
            value={row.cart_model_id}
            onChange={(v) => patch(idx, { cart_model_id: v })}
            options={models.map((m) => ({
              value: m.id,
              label: `${m.model} · ${cartColorMeta(m.color).label}`,
            }))}
          />
          <InputNumber
            min={1}
            max={1000}
            placeholder="Кол-во"
            value={row.qty}
            onChange={(v) => patch(idx, { qty: v })}
            style={{ width: 100 }}
          />
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            aria-label={`Убрать позицию ${idx + 1}`}
            onClick={() => onChange(value.filter((_, i) => i !== idx))}
          />
        </Space>
      ))}
      <Button
        size="small"
        icon={<PlusOutlined />}
        onClick={() => onChange([...(value || []), { cart_model_id: undefined, qty: 1 }])}
      >
        Добавить позицию
      </Button>
    </div>
  );
}

function RequestFormModal({ request, models, onClose, onSaved }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = !!request;

  const submit = async () => {
    setSaving(true);
    try {
      const v = await form.validateFields();
      const items = (v.items || [])
        .filter((i) => i.cart_model_id && i.qty > 0)
        .map((i) => ({ cart_model_id: i.cart_model_id, qty: i.qty }));
      const ids = items.map((i) => i.cart_model_id);
      if (new Set(ids).size !== ids.length) {
        message.error('Одна модель не может быть двумя позициями');
        setSaving(false);
        return;
      }
      const body = { comment: v.comment || undefined, items };
      const res = editing
        ? await api(`/api/requests/${request.id}`, { method: 'PATCH', body })
        : await api('/api/requests', { method: 'POST', body });
      message.success(editing ? `${res.number} обновлена` : `Создана ${res.number}`);
      onSaved();
    } catch (e) {
      if (e?.errorFields) return;
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={editing ? `Правка ${request.number}` : 'Новая заявка на закупку'}
      okText={editing ? 'Сохранить' : 'Создать'}
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
      width={620}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          comment: request?.comment,
          items: request?.items?.length
            ? request.items.map((i) => ({ cart_model_id: i.cart_model_id, qty: i.qty }))
            : [{ cart_model_id: undefined, qty: 1 }],
        }}
      >
        <Form.Item name="items" label="Позиции (модель + количество)">
          <ItemsEditor models={models.filter((m) => m.active)} />
        </Form.Item>
        <Form.Item name="comment" label="Комментарий">
          <Input.TextArea rows={2} maxLength={2000} placeholder="например: замена тонера по актам за ноябрь" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function ReceiveModal({ request, onClose, onSaved }) {
  const { message } = AntdApp.useApp();
  const [amounts, setAmounts] = useState(() =>
    Object.fromEntries(request.items.map((i) => [i.id, Math.max(i.qty - i.received_qty, 0)])),
  );
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const lines = Object.entries(amounts)
        .filter(([, q]) => q > 0)
        .map(([item_id, qty]) => ({ item_id: Number(item_id), qty }));
      if (!lines.length) {
        message.info('Укажите количество хотя бы по одной позиции');
        setSaving(false);
        return;
      }
      const res = await api(`/api/requests/${request.id}/receive`, {
        method: 'POST',
        body: { lines, comment: comment || undefined },
      });
      message.success(
        res.status === 'received'
          ? `${res.number}: заявка закрыта, единицы на складе`
          : `Частичная приёмка: +${lines.reduce((a, l) => a + l.qty, 0)} шт на склад`,
      );
      onSaved();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title={`Приёмка ${request.number}`}
      okText="Принять на склад"
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        Принятое количество сразу встанет на склад как отдельные картриджи
        «модель №N». Остаток останется в заявке.
      </Typography.Paragraph>
      {request.items.map((i) => {
        const left = i.qty - i.received_qty;
        return (
          <Space key={i.id} style={{ display: 'flex', marginBottom: 8 }} align="center">
            <span style={{ minWidth: 220 }}>
              {i.model} · принято {i.received_qty}/{i.qty}
            </span>
            <InputNumber
              min={0}
              max={left}
              disabled={left === 0}
              value={amounts[i.id] ?? 0}
              onChange={(v) => setAmounts((p) => ({ ...p, [i.id]: v ?? 0 }))}
              style={{ width: 110 }}
              aria-label={`Принять ${i.model}`}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              осталось {left}
            </Typography.Text>
          </Space>
        );
      })}
      <Input
        placeholder="Комментарий (например: накладная №…)"
        maxLength={500}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        style={{ marginTop: 8 }}
      />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function RequestDrawer({ requestId, statuses, onClose }) {
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api(`/api/requests/${requestId}`, { signal }),
    [requestId],
    { initial: null },
  );
  return (
    <Drawer open width={560} onClose={onClose} title={data ? `Заявка ${data.number}` : 'Заявка'} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        data && (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Статус">
                <StatusTag status={data.status} labels={statuses} />
              </Descriptions.Item>
              <Descriptions.Item label="Автор">{data.created_by || '—'}</Descriptions.Item>
              <Descriptions.Item label="Комментарий">{data.comment || '—'}</Descriptions.Item>
              <Descriptions.Item label="Создано">
                {new Date(data.created_at).toLocaleString('ru-RU')}
              </Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5} style={{ marginTop: 16 }}>
              Позиции
            </Typography.Title>
            <DataTable
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={data.items}
              columns={[
                { title: 'Модель', dataIndex: 'model' },
                { title: 'Запрошено', dataIndex: 'qty', width: 110 },
                { title: 'Принято', dataIndex: 'received_qty', width: 110 },
                {
                  title: 'Склад',
                  key: 'stock',
                  width: 130,
                  render: (_, i) => (
                    <Link to={`/cartridges?q=${encodeURIComponent(i.model)}`}>{i.received_qty} шт</Link>
                  ),
                },
              ]}
            />
            <Typography.Paragraph type="secondary" style={{ marginTop: 12, fontSize: 12 }}>
              Единиц создано из заявки: {data.units_created}
            </Typography.Paragraph>
          </>
        )
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
export default function Requests() {
  useDocumentTitle('Заявки на закупку');
  const { message } = AntdApp.useApp();
  const { canWrite, isAdmin } = useAuth();

  const [formFor, setFormFor] = useState(null); // null | 'new' | request
  const [receiveFor, setReceiveFor] = useState(null);
  const [drawerId, setDrawerId] = useState(null);

  const [st, setSt] = useQueryState({ page: 1, page_size: 20, q: '', status: undefined });
  const { page, page_size: pageSize, q, status } = st;

  const { data: meta } = useAsyncList((signal) => api('/api/requests/statuses', { signal }), [], {
    initial: [],
  });
  const statuses = useMemo(
    () => Object.fromEntries((meta || []).map((s) => [s.key, s.label])),
    [meta],
  );
  const modelsList = useAsyncList((signal) => api('/api/cart-models', { signal }), [], { initial: [] });

  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => {
    if (qDeb !== q) setSt({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const params = useMemo(() => {
    const p = { page: String(page), page_size: String(pageSize) };
    if (q) p.q = q;
    if (status) p.status = status;
    return p;
  }, [page, pageSize, q, status]);

  const { data, loading, error, reload } = useAsyncList(
    (signal) => api(`/api/requests?${new URLSearchParams(params)}`, { signal }),
    [params],
    { initial: null },
  );

  const doTransition = async (id, to) => {
    try {
      const res = await api(`/api/requests/${id}/transition`, { method: 'POST', body: { to } });
      message.success(`${res.number}: ${statuses[res.status] || res.status}`);
      reload();
    } catch (e) {
      message.error(e.message);
    }
  };

  const columns = [
    {
      title: 'Номер',
      dataIndex: 'number',
      render: (v, r) => (
        <Button type="link" style={{ padding: 0 }} onClick={() => setDrawerId(r.id)}>
          {v}
        </Button>
      ),
    },
    { title: 'Статус', dataIndex: 'status', width: 120, render: (v) => <StatusTag status={v} labels={statuses} /> },
    {
      title: 'Позиции',
      key: 'items',
      render: (_, r) => itemsSummary(r.items) || '—',
    },
    {
      title: 'Единиц создано',
      dataIndex: 'units_created',
      width: 140,
      render: (v, r) => `${v} из ${r.items.reduce((a, i) => a + i.qty, 0)}`,
    },
    { title: 'Автор', dataIndex: 'created_by', width: 120, render: (v) => v || '—' },
    {
      title: 'Дата',
      dataIndex: 'created_at',
      width: 150,
      render: (v) => new Date(v).toLocaleDateString('ru-RU'),
    },
    (canWrite || isAdmin) && {
      title: 'Действия',
      key: 'actions',
      width: 210,
      render: (_, r) => (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Space size={2} wrap>
            {canWrite && r.status === 'draft' && (
              <>
                <Button size="small" icon={<PlusOutlined />} onClick={() => setFormFor(r)}>
                  Править
                </Button>
                <Popconfirm
                  title="Отправить в закупку?"
                  okText="Отправить"
                  onConfirm={() => doTransition(r.id, 'ordered')}
                >
                  <Button size="small" type="primary" ghost>
                    В закупку
                  </Button>
                </Popconfirm>
              </>
            )}
            {canWrite && r.status === 'ordered' && (
              <Button size="small" type="primary" onClick={() => setReceiveFor(r)}>
                Приёмка
              </Button>
            )}
            {isAdmin && (r.status === 'draft' || r.status === 'ordered') && (
              <Popconfirm
                title="Отменить заявку?"
                okText="Отменить"
                okButtonProps={{ danger: true }}
                onConfirm={() => doTransition(r.id, 'cancelled')}
              >
                <Button size="small" danger>
                  Отменить
                </Button>
              </Popconfirm>
            )}
          </Space>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Заявки на закупку"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Заявки на закупку' }]}
        extra={
          canWrite && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setFormFor('new')}>
              Создать заявку
            </Button>
          )
        }
      />

      <Space wrap style={{ marginBottom: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Заявки: номер, модель, комментарий"
          style={{ width: 280 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Segmented
          aria-label="Фильтр по статусу заявки"
          value={status || 'all'}
          onChange={(v) => setSt({ status: v === 'all' ? undefined : v, page: 1 })}
          options={[
            { label: 'Все', value: 'all' },
            ...(meta || []).map((s) => ({ label: s.label, value: s.key })),
          ]}
        />
      </Space>

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="id"
          columns={columns.filter(Boolean)}
          dataSource={data?.items ?? []}
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total: data?.total ?? 0,
            showSizeChanger: true,
            showTotal: (t) => `Всего: ${t}`,
          }}
          onChange={(pag) => setSt({ page: pag.current, page_size: pag.pageSize })}
          emptyText="Заявок пока нет"
        />
      )}

      {(formFor === 'new' || (formFor && formFor.status === 'draft')) && (
        <RequestFormModal
          request={formFor === 'new' ? null : formFor}
          models={modelsList.data || []}
          onClose={() => setFormFor(null)}
          onSaved={() => {
            setFormFor(null);
            reload();
          }}
        />
      )}
      {receiveFor && (
        <ReceiveModal
          request={receiveFor}
          onClose={() => setReceiveFor(null)}
          onSaved={() => {
            setReceiveFor(null);
            reload();
          }}
        />
      )}
      {drawerId != null && (
        <RequestDrawer requestId={drawerId} statuses={statuses} onClose={() => setDrawerId(null)} />
      )}
    </>
  );
}
