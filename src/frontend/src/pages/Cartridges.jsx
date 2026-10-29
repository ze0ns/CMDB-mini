import {
  DeleteOutlined,
  DownloadOutlined,
  SearchOutlined,
  EditOutlined,
  PlusOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Radio,
  Segmented,
  Select,
  Space,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { cartActionLabel, cartColorMeta, cartStatusMeta } from '../cartStatuses';
import { downloadCsv } from '../utils/csv';
import { useLifecycle } from '../lifecycle';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';

function ColorTag({ color }) {
  const m = cartColorMeta(color);
  return <Tag color={m.color}>{m.label}</Tag>;
}

function StatusTag({ status }) {
  const m = cartStatusMeta(status);
  return <Tag color={m.color}>{m.label}</Tag>;
}

function UsageCell({ row }) {
  if (row.status !== 'in_use' && row.used_pages == null) return '—';
  const used = row.used_pages;
  if (used == null) {
    return row.installed_counter == null
      ? 'нет счётчика'
      : `с ${row.installed_counter.toLocaleString('ru-RU')} стр.`;
  }
  const res = row.resource_pages;
  const pct = res ? Math.min(Math.round((used / res) * 100), 100) : null;
  // UX Этап-1: визуальная тревога — ≥80% ресурса оранжевый, ≥95% красный
  const danger = pct == null ? undefined : pct >= 95 ? '#cf1322' : pct >= 80 ? '#d46b08' : undefined;
  return (
    <Space size={6}>
      <span style={{ whiteSpace: 'nowrap', color: danger }}>
        {used.toLocaleString('ru-RU')} стр.
      </span>
      {pct != null && (
        <Progress
          percent={pct}
          size="small"
          status={pct >= 100 ? 'exception' : pct >= 80 ? 'warning' : 'normal'}
          style={{ width: 90, marginBottom: 0 }}
        />
      )}
    </Space>
  );
}

// ---------------------------------------------------------------------------
// Модалка перевода по автомату. Жёсткая совместимость/слот — на сервере
// (422/409 с внятными сообщениями); здесь подсказываем занятые слоты и
// показываем только разрешённые цели.
// ---------------------------------------------------------------------------
function TransitionModal({ unit, meta, onClose, onDone }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [mfpOptions, setMfpOptions] = useState(null);
  const target = Form.useWatch('to_status', form);

  // B5: статусы, скрытые витриной cart_lifecycle, не предлагаются как цель
  // перевода (старые записи с ними остаются видны в реестре и фильтрах).
  const hidden = new Set(
    (meta?.statuses || []).filter((st) => st.enabled === false).map((st) => st.key),
  );
  const allowed = (meta?.allowed_transitions?.[unit.status] || [])
    .filter((key) => !hidden.has(key))
    .map((key) => ({
      value: key,
      label: cartStatusMeta(key).label,
    }));

  // список МФУ подгружаем при выборе цели «В работе»
  useEffect(() => {
    if (target !== 'in_use' || mfpOptions) return;
    let dead = false;
    (async () => {
      try {
        const [page, busy] = await Promise.all([
          api(`/api/ci?type=mfu&page=1&page_size=200`),
          api(`/api/cartridges?status=in_use&page=1&page_size=200`),
        ]);
        if (dead) return;
        const taken = {};
        for (const c of busy.items) {
          if (c.mfp_id) taken[`${c.mfp_id}:${c.color}`] = c.name;
        }
        setMfpOptions(
          page.items.map((ci) => ({
            value: ci.id,
            taken: taken[`${ci.id}:${unit.color}`] || null,
            label: `${ci.name} (#${ci.id})${(ci.attributes?.model || '').trim() ? ` · ${ci.attributes.model.trim()}` : ''}`,
          })),
        );
      } catch (e) {
        if (!dead) message.error(e.message);
      }
    })();
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const submit = async () => {
    setSaving(true);
    try {
      const v = await form.validateFields();
      const res = await api(`/api/cartridges/${unit.id}/transition`, {
        method: 'POST',
        body: {
          to_status: v.to_status,
          mfp_id: v.to_status === 'in_use' ? v.mfp_id : undefined,
          comment: v.comment || undefined,
        },
      });
      message.success(`Статус: ${cartStatusMeta(res.status).label}`);
      onDone();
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
      title={`Перевести: ${unit.name}`}
      okText="Перевести"
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Space style={{ marginBottom: 12 }} wrap>
        <StatusTag status={unit.status} />
        <ColorTag color={unit.color} />
      </Space>
      <Form form={form} layout="vertical" initialValues={{ to_status: allowed[0]?.value }}>
        <Form.Item name="to_status" label="Новый статус" rules={[{ required: true }]}>
          <Radio.Group
            options={allowed}
            optionType="button"
            buttonStyle="solid"
            disabled={!allowed.length}
          />
        </Form.Item>
        {target === 'in_use' && (
          <Form.Item
            name="mfp_id"
            label="МФУ (установка проверяет совместимость модели)"
            rules={[{ required: true, message: 'Выберите МФУ' }]}
          >
            <Select
              showSearch
              placeholder={mfpOptions ? 'Выберите МФУ' : 'Загрузка списка МФУ…'}
              loading={!mfpOptions}
              optionFilterProp="label"
              options={(mfpOptions || []).map((o) => ({
                value: o.value,
                disabled: !!o.taken,
                label: o.taken ? `${o.label} — слот занят: ${o.taken}` : o.label,
              }))}
            />
          </Form.Item>
        )}
        <Form.Item name="comment" label="Комментарий">
          <Input.TextArea rows={2} maxLength={500} placeholder="например: мало краски, отправлен на заправку" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function CreateModal({ models, mfus, onClose, onDone }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [mfpSel, setMfpSel] = useState(undefined);
  const visible = mfpSel ? models.filter((m) => (m.mfp_models || []).some((x) => x.id === mfpSel)) : models;
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      const v = await form.validateFields();
      await api('/api/cartridges', {
        method: 'POST',
        body: {
          cart_model_id: v.cart_model_id,
          name: v.name || undefined,
          location: v.location || undefined,
          comment: v.comment || undefined,
        },
      });
      message.success('Картридж оприходован на склад');
      onDone();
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
      title="Новый картридж"
      okText="Оприходовать"
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Form.Item
          label="Совместимость с МФУ"
          tooltip="Необязательно: выберите модель МФУ — список моделей картриджей сузится до совместимых с ней"
        >
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="Фильтр по совместимости МФУ"
            placeholder="Все модели (без фильтра)"
            value={mfpSel}
            onChange={(v) => setMfpSel(v || undefined)}
            options={(mfus || []).map((mm) => ({ value: mm.id, label: mm.display }))}
          />
        </Form.Item>
        <Form.Item name="cart_model_id" label="Модель картриджа" rules={[{ required: true, message: 'Выберите модель' }]}>
          <Select
            showSearch
            optionFilterProp="label"
            placeholder={
              visible.length
                ? undefined
                : mfpSel
                  ? 'Для этого МФУ совместимых моделей нет'
                  : 'Нет активных моделей — заведите в «Модели картриджей»'
            }
            options={visible.map((m) => ({
              value: m.id,
              label: `${m.model} · ${cartColorMeta(m.color).label}${m.resource_pages ? ` · ${m.resource_pages.toLocaleString('ru-RU')} стр.` : ''}`,
            }))}
          />
        </Form.Item>
        <Form.Item name="location" label="Локация" tooltip="Площадка/место хранения; при установке в МФУ подставляется локация МФУ">
          <Input maxLength={128} placeholder="Краснодар, кабинет 201…" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
function DetailDrawer({ unitId, onClose }) {
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api(`/api/cartridges/${unitId}`, { signal }),
    [unitId],
    { initial: null },
  );
  const u = data;
  return (
    <Drawer open width={520} onClose={onClose} title={u ? u.name : 'Картридж'} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        u && (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Статус">
                <StatusTag status={u.status} />
              </Descriptions.Item>
              <Descriptions.Item label="Модель">
                {u.model} <ColorTag color={u.color} />
              </Descriptions.Item>
              <Descriptions.Item label="Локация">{u.location || '—'}</Descriptions.Item>
              <Descriptions.Item label="МФУ">
                {u.mfp_id ? (
                  <Link to={`/ci/${u.mfp_id}`}>{u.mfp_name}</Link>
                ) : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="Расход">
                <UsageCell row={u} />
                {u.resource_pages ? ` из ${u.resource_pages.toLocaleString('ru-RU')} стр.` : ''}
              </Descriptions.Item>
              <Descriptions.Item label="Заправок">{u.refill_count}</Descriptions.Item>
              {u.comment && <Descriptions.Item label="Комментарий">{u.comment}</Descriptions.Item>}
            </Descriptions>
            <Typography.Title level={5} style={{ marginTop: 16 }}>
              История
            </Typography.Title>
            <DataTable
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={u.events}
              columns={[
                {
                  title: 'Событие',
                  dataIndex: 'action',
                  render: (a) => cartActionLabel(a),
                },
                {
                  title: 'Дата',
                  dataIndex: 'created_at',
                  render: (v) => new Date(v).toLocaleString('ru-RU'),
                },
                { title: 'Кем', dataIndex: 'username', render: (v) => v || '—' },
                { title: 'Комментарий', dataIndex: 'comment', render: (v) => v || '—' },
              ]}
              emptyText="Событий нет"
            />
          </>
        )
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// UX Этап-2: вкладки отчётов в реестре картриджей.

const PCT_COLORS = { warn: '#d46b08', danger: '#cf1322' };

function pctColor(v) {
  if (v == null) return undefined;
  if (v >= 95) return PCT_COLORS.danger;
  if (v >= 80) return PCT_COLORS.warn;
  return undefined;
}

function StockTab() {
  const { message } = AntdApp.useApp();
  const [exporting, setExporting] = useState(false);
  const stock = useAsyncList(
    (signal) => api('/api/cartridges/report/stock', { signal }),
    [],
  );
  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadCsv('/api/cartridges/report/stock', { format: 'csv' }, 'cmdb_stock_report');
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };
  const columns = [
    { title: 'Модель', dataIndex: 'model' },
    { title: 'Цвет', dataIndex: 'color', width: 80, render: (v) => <ColorTag color={v} /> },
    {
      title: 'Ресурс, стр.',
      dataIndex: 'resource_pages',
      render: (v) => (v == null ? '—' : v.toLocaleString('ru-RU')),
    },
    { title: 'На складе, шт.', dataIndex: 'in_stock', width: 110 },
    {
      title: 'Запас, стр.',
      dataIndex: 'stock_pages',
      render: (v) => v.toLocaleString('ru-RU'),
    },
    { title: 'В работе', dataIndex: 'in_use', width: 90 },
    { title: 'На заправке', dataIndex: 'service', width: 100 },
    { title: 'Списано', dataIndex: 'discarded', width: 90 },
    {
      title: 'Расход ресурса, %',
      dataIndex: 'avg_used_pct',
      render: (v) =>
        v == null ? (
          <Typography.Text type="secondary">нет данных</Typography.Text>
        ) : (
          <span style={{ color: pctColor(v), whiteSpace: 'nowrap' }}>{v}%</span>
        ),
    },
  ];
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          onClick={exportRows}
          aria-label="Экспорт остатков"
        >
          Экспорт CSV
        </Button>
      </Space>
      {stock.error ? (
        <ErrorState error={stock.error} onRetry={stock.reload} />
      ) : (
        <DataTable
          rowKey="model"
          columns={columns}
          dataSource={stock.data || []}
          loading={stock.loading}
          pagination={false}
          emptyText="Нет картриджей — склад пуст"
        />
      )}
    </>
  );
}

function MovementTab() {
  const { message } = AntdApp.useApp();
  const [exporting, setExporting] = useState(false);
  const [from, setFrom] = useState(undefined);
  const [to, setTo] = useState(undefined);
  const p = {};
  if (from) p.from = from;
  if (to) p.to = to;
  const qs = new URLSearchParams(p).toString();
  const mv = useAsyncList(
    (signal) => api(`/api/cartridges/report/movements${qs ? `?${qs}` : ''}`, { signal }),
    [from, to],
  );
  const exportRows = async () => {
    setExporting(true);
    try {
      const cp = { format: 'csv', ...p };
      await downloadCsv('/api/cartridges/report/movements', cp, 'cmdb_movements_report');
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };
  const columns = [
    { title: 'Событие', dataIndex: 'label' },
    { title: 'Модель', dataIndex: 'model' },
    { title: 'Количество', dataIndex: 'count', width: 140 },
  ];
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker
          aria-label="Движение: с даты"
          placeholder="С даты"
          onChange={(_, ds) => setFrom(ds || undefined)}
          allowClear
        />
        <DatePicker
          aria-label="Движение: по дату"
          placeholder="По дату"
          onChange={(_, ds) => setTo(ds || undefined)}
          allowClear
        />
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          onClick={exportRows}
          aria-label="Экспорт движения"
        >
          Экспорт CSV
        </Button>
      </Space>
      {mv.error ? (
        <ErrorState error={mv.error} onRetry={mv.reload} />
      ) : (
        <DataTable
          rowKey={(r) => `${r.action}|${r.model}`}
          columns={columns}
          dataSource={mv.data || []}
          loading={mv.loading}
          pagination={false}
          emptyText="Событий за период нет"
        />
      )}
    </>
  );
}

export default function Cartridges() {
  useDocumentTitle('Картриджи');
  useLifecycle(); // витрина cart_lifecycle: перерисовка тегов после сохранения настроек
  const { message } = AntdApp.useApp();
  const { canWrite, isAdmin } = useAuth();
  const [formState, setFormState] = useState({ open: false });
  const [transitionFor, setTransitionFor] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [exporting, setExporting] = useState(false);

  const [st, setSt] = useQueryState({
    page: 1,
    page_size: 20,
    q: '',
    status: undefined,
    location: undefined,
    model: undefined,
    mfp_model: undefined,
    sort: undefined,
    order: 'asc',
  });
  const { page, page_size: pageSize, q, status, location, model, mfp_model, sort, order } = st;

  const metaList = useAsyncList((signal) => api('/api/cartridges/meta', { signal }), [], {
    initial: null,
  });
  const modelsList = useAsyncList((signal) => api('/api/cart-models?active=true', { signal }), [], {
    initial: [],
  });

  // R2-4-паттерн (B5): серверный CSV наследует фильтры и сортировку — весь набор.
  const exportRows = async () => {
    setExporting(true);
    try {
      const p = {};
      if (q) p.q = q;
      if (status) p.status = status;
      if (location) p.location = location;
      if (model) p.cart_model_id = model;
      if (mfp_model) p.mfp_model_id = mfp_model;
      if (sort) {
        p.sort = sort;
        p.order = order;
      }
      await downloadCsv('/api/cartridges/export', p, 'cmdb_cartridges');
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };

  const [tab, setTab] = useState('units');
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
    if (location) p.location = location;
    if (model) p.cart_model_id = model;
    if (mfp_model) p.mfp_model_id = mfp_model;
    if (sort) {
      p.sort = sort;
      p.order = order;
    }
    return p;
  }, [page, pageSize, q, status, location, model, mfp_model, sort, order]);

  const { data, loading, error, reload } = useAsyncList(
    (signal) => api(`/api/cartridges?${new URLSearchParams(params)}`, { signal }),
    [params],
    { initial: null },
  );

  const reloadAll = useCallback(() => {
    reload();
    metaList.reload?.();
  }, [reload, metaList]);

  const onTableChange = (pag, _f, sorter) => {
    const patch = { page: pag.current, page_size: pag.pageSize };
    if (sorter?.field && sorter.order) {
      patch.sort = sorter.field;
      patch.order = sorter.order === 'ascend' ? 'asc' : 'desc';
    }
    setSt(patch);
  };

  const columns = useMemo(
    () => [
      {
        title: 'Картридж',
        dataIndex: 'name',
        sorter: true,
        sortOrder: sort === 'name' ? (order === 'asc' ? 'ascend' : 'descend') : null,
        render: (name, r) => (
          <Button type="link" style={{ padding: 0 }} onClick={() => setDetailId(r.id)}>
            {name}
          </Button>
        ),
      },
      {
        title: 'Статус',
        dataIndex: 'status',
        width: 130,
        render: (v) => <StatusTag status={v} />,
      },
      {
        title: 'МФУ',
        dataIndex: 'mfp_name',
        render: (v, r) => (v ? <Link to={`/ci/${r.mfp_id}`}>{v}</Link> : '—'),
      },
      {
        title: 'Локация',
        dataIndex: 'location',
        render: (v) => v || <Typography.Text type="secondary">не указана</Typography.Text>,
      },
      {
        title: 'Расход',
        key: 'usage',
        render: (_, r) => <UsageCell row={r} />,
      },
      {
        title: 'Заправок',
        dataIndex: 'refill_count',
        width: 90,
      },
      canWrite && {
        title: 'Действия',
        key: 'actions',
        width: 130,
        render: (_, r) => (
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Space size={2}>
              <Button
                size="small"
                type="text"
                icon={<SwapOutlined />}
                aria-label={`Перевести статус ${r.name}`}
                title="Перевести статус"
                disabled={r.status === 'discarded' || !(metaList.data?.allowed_transitions?.[r.status] || []).length}
                onClick={() => setTransitionFor(r)}
              />
              <Button
                size="small"
                type="text"
                icon={<EditOutlined />}
                aria-label={`Открыть ${r.name}`}
                title="Карточка и история"
                onClick={() => setDetailId(r.id)}
              />
              {isAdmin && (r.status === 'in_stock' || r.status === 'discarded') && (
                <Popconfirm
                  title={`Удалить ${r.name}?`}
                  okText="Удалить"
                  onConfirm={async () => {
                    try {
                      await api(`/api/cartridges/${r.id}`, { method: 'DELETE' });
                      reload();
                    } catch (e) {
                      message.error(e.message); // 409 про переходы — сервер отвечает по-русски
                    }
                  }}
                >
                  <Button
                    size="small"
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={`Удалить ${r.name}`}
                  />
                </Popconfirm>
              )}
            </Space>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canWrite, isAdmin, sort, order, metaList.data],
  );

  const segValue = status && !Array.isArray(status) ? status : 'all';
  const rows = data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Картриджи"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Картриджи' }]}
        extra={
          tab === 'units' && (
            <Space wrap>
              <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportRows}>
                Экспорт CSV
              </Button>
              {canWrite && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => setFormState({ open: true })}
                >
                  Оприходовать
                </Button>
              )}
            </Space>
          )
        }
      />

      <Tabs
        aria-label="Вкладки учёта картриджей"
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'units',
            label: 'Единицы',
            children: (
              <>
                <Space wrap style={{ marginBottom: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Картриджи: модель, инв. №, SN"
          style={{ width: 260 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Select
          allowClear
          showSearch
          aria-label="Фильтр по модели"
          placeholder="Модель"
          optionFilterProp="label"
          style={{ minWidth: 200 }}
          value={model}
          onChange={(v) => setSt({ model: v || undefined, page: 1 })}
          options={(modelsList.data || []).map((m) => ({ value: m.id, label: m.model }))}
        />
        <Select
          allowClear
          showSearch
          aria-label="Фильтр по модели МФУ"
          placeholder="Модель МФУ"
          optionFilterProp="label"
          style={{ minWidth: 200 }}
          value={mfp_model}
          onChange={(v) => setSt({ mfp_model: v || undefined, page: 1 })}
          options={(metaList.data?.mfu_models ?? []).map((m) => ({
            value: m.id,
            label: m.display,
          }))}
        />
        <Select
          allowClear
          showSearch
          aria-label="Фильтр по локации"
          placeholder="Локация"
          optionFilterProp="label"
          style={{ minWidth: 180 }}
          value={location}
          onChange={(v) => setSt({ location: v || undefined, page: 1 })}
          options={(metaList.data?.locations ?? []).map((v) => ({ value: v, label: v }))}
        />
        <Segmented
          aria-label="Фильтр по статусу"
          value={segValue}
          onChange={(v) => setSt({ status: v === 'all' ? undefined : v, page: 1 })}
          options={[
            { label: 'Все', value: 'all' },
            ...(metaList.data?.statuses ?? []).map((s) => ({ label: s.label, value: s.key })),
          ]}
        />
      </Space>

      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="id"
          columns={columns.filter(Boolean)}
          dataSource={rows}
          loading={loading}
          onChange={onTableChange}
          pagination={{
            current: page,
            pageSize,
            total: data?.total ?? 0,
            showSizeChanger: true,
            showTotal: (t) => `Всего: ${t}`,
          }}
          emptyText={
            modelsList.data?.length
              ? 'Нет картриджей под фильтр'
              : 'Склад пуст: заведите модели в «Модели картриджей» и оприходуйте первый картридж'
          }
        />
      )}

              </>
            ),
          },
          {
            key: 'stock',
            label: 'Остатки',
            children: <StockTab />,
          },
          {
            key: 'movement',
            label: 'Движение',
            children: <MovementTab />,
          },
        ]}
      />

      {formState.open && (
        <CreateModal
          models={(modelsList.data || []).filter((m) => m.active)}
          mfus={metaList.data?.mfu_models ?? []}
          onClose={() => setFormState({ open: false })}
          onDone={() => {
            setFormState({ open: false });
            reload();
          }}
        />
      )}
      {transitionFor && (
        <TransitionModal
          unit={transitionFor}
          meta={metaList.data}
          onClose={() => setTransitionFor(null)}
          onDone={() => {
            setTransitionFor(null);
            reloadAll();
          }}
        />
      )}
      {detailId != null && <DetailDrawer unitId={detailId} onClose={() => setDetailId(null)} />}
    </>
  );
}
