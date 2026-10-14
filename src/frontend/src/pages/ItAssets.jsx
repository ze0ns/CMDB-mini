import { DeleteOutlined, DownloadOutlined, EditOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  Card,
  DatePicker,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, apiAll } from '../api';
import { useAuth } from '../auth';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import GroupedTable from '../components/GroupedTable';
import IdentityQr from '../components/IdentityQr';
import PageHeader from '../components/PageHeader';
import SearchSelect from '../components/SearchSelect';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useDirtyClose from '../hooks/useDirtyClose';
import useQueryState from '../hooks/useQueryState';
import { toISODate } from '../lib/format';
import { ASSET_CATEGORY_LABELS, ASSET_STATUS_META, STATUS_META } from '../status';
import { activatable } from '../utils/a11y';
import { downloadCsv } from '../utils/csv';
import { highlight } from '../utils/highlight';

// ИТ-Активы (ITAM): контейнер, в состав которого входят несколько КЕ и ПО.

const CATEGORY_LABELS = ASSET_CATEGORY_LABELS;
const STATUS_LABELS = Object.fromEntries(
  Object.entries(ASSET_STATUS_META).map(([code, meta]) => [code, meta.label]),
);
const STATUS_COLORS = Object.fromEntries(
  Object.entries(ASSET_STATUS_META).map(([code, meta]) => [code, meta.color]),
);

// ---------------------------------------------------------------------------
// Модалка создания/редактирования
// ---------------------------------------------------------------------------
function AssetModal({ open, asset, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (asset) {
      form.setFieldsValue({
        ...asset,
        purchase_date: asset.purchase_date ? dayjs(asset.purchase_date) : null,
      });
    } else {
      form.setFieldsValue({ status: 'in_use', category: 'other' });
    }
  }, [open, asset, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const payload = {
        ...values,
        // §11.1: транспорт дат — только через lib/format (ISO для бэкенда)
        purchase_date: toISODate(values.purchase_date) ?? null,
      };
      if (asset) {
        await api(`/api/it-assets/${asset.id}`, { method: 'PATCH', body: payload });
        message.success('ИТ-актив обновлён');
      } else {
        await api('/api/it-assets', { method: 'POST', body: payload });
        message.success('ИТ-актив создан');
      }
      onSaved();
      onClose();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={asset ? `ИТ-актив #${asset.id}` : 'Новый ИТ-актив'}
      okText={asset ? 'Сохранить' : 'Создать'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="name"
          label="Название"
          rules={[{ required: true, message: 'Укажите название' }]}
        >
          <Input maxLength={256} placeholder="Напр.: Сервис заказов" />
        </Form.Item>
        <Form.Item name="asset_code" label="Инвентарный номер">
          <Input maxLength={64} placeholder="INV-1001" />
        </Form.Item>
        <Form.Item name="category" label="Категория">
          <Select
            options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        </Form.Item>
        <Form.Item name="owner" label="Владелец / подразделение">
          <Input maxLength={256} />
        </Form.Item>
        <Form.Item name="status" label="Статус">
          <Select
            options={Object.entries(STATUS_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="purchase_date" label="Дата покупки" style={{ flex: 1 }}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="cost" label="Стоимость, ₽" style={{ flex: 1 }}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        <Form.Item name="description" label="Описание">
          <Input.TextArea rows={3} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Состав актива: КЕ и ПО (m2m)
// ---------------------------------------------------------------------------
// R2-2: пикер состава с серверным поиском (раньше тянул page_size=200 всего
// справочника; КЕ/ПО с id за пределами страницы были недоступны).
function AttachSelect({ url, label, excludeValues, placeholder, onAdd, canWrite }) {
  const [value, setValue] = useState();
  if (!canWrite) return null;
  return (
    <Space.Compact style={{ marginBottom: 12, display: 'flex' }}>
      <SearchSelect
        url={url}
        label={label}
        valueKey="id"
        excludeValues={excludeValues}
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={setValue}
        style={{ flex: 1 }}
      />
      <Button
        type="primary"
        disabled={!value}
        onClick={() => {
          onAdd(value);
          setValue(undefined);
        }}
      >
        Добавить
      </Button>
    </Space.Compact>
  );
}

function AssetsDrawer({ assetId, onClose, canWrite }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  // R1-2: abort+seq-guard при смене assetId. R2-2: списки cis/software
  // (по 200 строк) больше не тянем — пикеры ищут на сервере.
  const { data: view, loading, reload: load } = useAsyncList(
    (signal) =>
      assetId
        ? Promise.all([
            api(`/api/it-assets/${assetId}`, { signal }),
            api('/api/ci/types', { signal }),
          ]).then(([d, typeList]) => ({ detail: d, types: typeList }))
        : Promise.resolve(null),
    [assetId],
    { initial: null, onError: (e) => message.error(e.message) },
  );
  const detail = assetId ? view?.detail ?? null : null;
  // стабильная ссылка на types между рендерами одного view (memo-зависимости)
  const types = useMemo(() => view?.types ?? [], [view]);

  const typeByCode = useMemo(
    () => Object.fromEntries(types.map((t) => [t.code, t.name])),
    [types],
  );
  const typeById = useMemo(
    () => Object.fromEntries(types.map((t) => [t.id, t.name])),
    [types],
  );

  const ownCiIds = useMemo(
    () => new Set((detail?.cis || []).map((c) => c.id)),
    [detail],
  );
  const ownSwIds = useMemo(
    () => new Set((detail?.software || []).map((s) => s.id)),
    [detail],
  );

  const addCi = async (ciId) => {
    try {
      await api(`/api/it-assets/${assetId}/cis`, {
        method: 'POST',
        body: { ci_id: ciId },
      });
      message.success('КЕ включена в состав');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };
  const removeCi = async (ciId) => {
    try {
      await api(`/api/it-assets/${assetId}/cis/${ciId}`, { method: 'DELETE' });
      message.success('КЕ исключена');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };
  const addSw = async (swId) => {
    try {
      await api(`/api/it-assets/${assetId}/software`, {
        method: 'POST',
        body: { software_id: swId },
      });
      message.success('ПО включено в состав');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };
  const removeSw = async (swId) => {
    try {
      await api(`/api/it-assets/${assetId}/software/${swId}`, { method: 'DELETE' });
      message.success('ПО исключено');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  return (
    <Drawer
      title={detail ? `ИТ-актив #${detail.id} — ${detail.name}` : 'ИТ-актив'}
      open={!!assetId}
      onClose={onClose}
      width={640}
      loading={loading}
    >
      {detail && (
        <>
          <Typography.Paragraph>
            {detail.description || 'Без описания.'} Владелец: {detail.owner || '—'}.
          </Typography.Paragraph>

          <Typography.Title level={5}>QR-код</Typography.Title>
          <IdentityQr
            items={[
              { label: 'Инвентарный номер', value: detail.asset_code },
              { label: 'Имя', value: detail.name },
              { label: 'Описание', value: detail.description },
              { label: 'Ответственный', value: detail.owner },
            ]}
            file={`asset-${detail.id}.svg`}
          />

          <Typography.Title level={5}>Конфигурационные единицы</Typography.Title>
          <AttachSelect
            canWrite={canWrite}
            url="/api/ci"
            label={(c) =>
              `${c.name}${typeById[c.ci_type_id] ? ` · ${typeById[c.ci_type_id]}` : ''} (#${c.id})`
            }
            excludeValues={[...ownCiIds]}
            placeholder="КЕ для включения — поиск по имени"
            onAdd={addCi}
          />
          {detail.cis.length === 0 ? (
            <Empty description="В состав не включено ни одной КЕ" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <DataTable
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={detail.cis}
              columns={[
                { title: 'КЕ', dataIndex: 'name' },
                { title: 'Тип', dataIndex: 'type_code', render: (c) => typeByCode[c] || c },
                {
                  title: 'Статус',
                  dataIndex: 'status',
                  render: (s) => {
                    const meta = STATUS_META[s] || { label: s, color: 'default' };
                    return <Tag color={meta.color}>{meta.label}</Tag>;
                  },
                },
                {
                  title: 'Zabbix',
                  dataIndex: 'zabbix',
                  width: 170,
                  render: (z) =>
                    z ? (
                      <Space direction="vertical" size={0}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          узел {z.host_id}
                          {z.groups?.length ? ` · ${z.groups.slice(0, 2).join(', ')}` : ''}
                        </Typography.Text>
                        {z.problems > 0 ? (
                          <Tag color="red">аварий: {z.problems}</Tag>
                        ) : (
                          <Tag color="green">аварий нет</Tag>
                        )}
                      </Space>
                    ) : (
                      '—'
                    ),
                },
                ...(canWrite
                  ? [
                      {
                        title: '',
                        key: 'act',
                        width: 60,
                        render: (_, rec) => (
                          <Popconfirm title="Исключить КЕ?" onConfirm={() => removeCi(rec.id)}>
                            <Button size="small" danger icon={<DeleteOutlined />} aria-label="Исключить КЕ" title="Исключить" />
                          </Popconfirm>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          )}

          <Typography.Title level={5} style={{ marginTop: 24 }}>
            Программное обеспечение
          </Typography.Title>
          <AttachSelect
            canWrite={canWrite}
            url="/api/assets/software"
            label={(row) => `${row.name}${row.version ? ` ${row.version}` : ''} (${row.vendor || '—'})`}
            excludeValues={[...ownSwIds]}
            placeholder="ПО для включения — поиск по имени"
            onAdd={addSw}
          />
          {detail.software.length === 0 ? (
            <Empty description="В состав не включено ни одной позиции ПО" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            <DataTable
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={detail.software}
              columns={[
                { title: 'ПО', dataIndex: 'name' },
                { title: 'Версия', dataIndex: 'version' },
                { title: 'Вендор', dataIndex: 'vendor' },
                ...(canWrite
                  ? [
                      {
                        title: '',
                        key: 'act',
                        width: 60,
                        render: (_, rec) => (
                          <Popconfirm title="Исключить ПО?" onConfirm={() => removeSw(rec.id)}>
                            <Button size="small" danger icon={<DeleteOutlined />} aria-label="Исключить ПО" title="Исключить" />
                          </Popconfirm>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          )}
        </>
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// Страница реестра ИТ-активов
// ---------------------------------------------------------------------------
export default function ItAssets() {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const { canWrite, isAdmin } = useAuth();

  const [query, setQuery] = useQueryState({
    q: '',
    status: undefined,
    category: undefined,
    grouped: undefined,
    sort: undefined,
    order: undefined,
    page: 1,
    page_size: 20,
  });
  const { q, status, category, page, page_size: pageSize, sort, order } = query;
  const grouped = query.grouped === '1';
  const setGrouped = (value) => setQuery({ grouped: value ? '1' : undefined });

  // P1-6: debounce-поиск (250 мс) без кнопки
  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => {
    if (qDeb !== q) setQuery({ q: qDeb || undefined, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [drawerId, setDrawerId] = useState(null);
  const [exporting, setExporting] = useState(false);

  useDocumentTitle('ИТ-Активы');

  // R2-4: экспорт CSV — серверный, наследует фильтры И сортировку (весь набор).
  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadCsv(
        '/api/it-assets/export',
        { q, status, category, sort, order },
        'cmdb_it_assets',
      );
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };

  const filters = {};
  if (q) filters.q = q;
  if (status) filters.status = status;
  if (category) filters.category = category;

  // R1-2: abort + seq-guard из useAsyncList.
  // R2-5: группировка — серверный /grouped (cap на категорию) вместо
  // последовательного apiAll всего множества.
  const { data, loading, error, reload: load } = useAsyncList(
    (signal) =>
      grouped
        ? api(
            `/api/it-assets/grouped?${new URLSearchParams({ ...filters, per_group: '50' })}`,
            { signal },
          )
        : api(
            // P1-4: серверная сортировка sort/order передаются в URL
            `/api/it-assets?${new URLSearchParams({
              page: String(page),
              page_size: String(pageSize),
              ...filters,
              ...(sort ? { sort } : {}),
              ...(order ? { order } : {}),
            })}`,
            { signal },
          ),
    [page, pageSize, q, status, category, sort, order, grouped],
    { initial: null },
  );

  const [fullGroups, setFullGroups] = useState({});
  const [loadingGroup, setLoadingGroup] = useState(null);
  useEffect(() => {
    setFullGroups({});
  }, [q, status, category, grouped]);

  const rows = useMemo(() => {
    if (!data) return [];
    if (grouped) return (data.groups ?? []).flatMap((g) => fullGroups[g.category] ?? g.items);
    return data.items ?? [];
  }, [data, grouped, fullGroups]);
  const total = data?.total ?? 0;
  const groupTotals = useMemo(
    () => Object.fromEntries((data?.groups ?? []).map((g) => [g.category, g.total])),
    [data],
  );

  const showAllGroup = useCallback(
    async (cat) => {
      setLoadingGroup(cat);
      try {
        const f = { category: cat };
        if (q) f.q = q;
        if (status) f.status = status;
        const all = await apiAll('/api/it-assets', f, { pageSize: 500, cap: 5000 });
        setFullGroups((prev) => ({ ...prev, [cat]: all.items }));
        if (all.truncated) {
          message.warning(`Группа показана частично: ${all.items.length} из ${all.total}`);
        }
      } catch (e) {
        message.error(e.message);
      } finally {
        setLoadingGroup(null);
      }
    },
    [q, status, message],
  );

  // R2-5: стабильные колбэки группировки
  const groupKeyAsset = useCallback((r) => r.category, []);
  const groupLabelAsset = useCallback((k) => CATEGORY_LABELS[k] || k || 'Без категории', []);
  const groupOrderAsset = useMemo(() => Object.keys(CATEGORY_LABELS), []);
  const rowClickAsset = useCallback(
    (rec) => ({
      style: { cursor: 'pointer' },
      onClick: () => setDrawerId(rec.id),
      // R4-1: строка доступна с клавиатуры (Enter/Space открывают drawer)
      ...activatable(() => setDrawerId(rec.id), `Открыть ИТ-актив: ${rec.name}`),
    }),
    [],
  );

  useEffect(() => {
    if (data?.truncated) {
      message.warning(`Показаны первые ${data.items.length} из ${data.total} записей`);
    }
  }, [data, message]);

  const remove = async (id) => {
    try {
      await api(`/api/it-assets/${id}`, { method: 'DELETE' });
      message.success('ИТ-актив удалён');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const sortOrderFor = (field) =>
    sort === field ? (order === 'asc' ? 'ascend' : 'descend') : null;

  const columns = [
    { title: '№', dataIndex: 'id', width: 60 },
    {
      title: 'Название',
      dataIndex: 'name',
      sorter: true,
      sortOrder: sortOrderFor('name'),
      render: (v) => highlight(v, q),
    },
    {
      title: 'Инв. №',
      dataIndex: 'asset_code',
      width: 120,
      sorter: true,
      sortOrder: sortOrderFor('asset_code'),
      render: (v) => highlight(v, q),
    },
    {
      title: 'Категория',
      dataIndex: 'category',
      width: 130,
      sorter: true,
      sortOrder: sortOrderFor('category'),
      render: (c) => CATEGORY_LABELS[c] || c,
    },
    {
      title: 'Владелец',
      dataIndex: 'owner',
      width: 160,
      sorter: true,
      sortOrder: sortOrderFor('owner'),
    },
    {
      title: 'Статус',
      dataIndex: 'status',
      width: 140,
      sorter: true,
      sortOrder: sortOrderFor('status'),
      render: (s) => <Tag color={STATUS_COLORS[s]}>{STATUS_LABELS[s] || s}</Tag>,
    },
    {
      title: 'Стоимость, ₽',
      dataIndex: 'cost',
      width: 130,
      sorter: true,
      sortOrder: sortOrderFor('cost'),
      render: (v) => (v == null ? '—' : v.toLocaleString('ru-RU')),
    },
  ];

  if (canWrite) {
    columns.push({
      title: 'Действия',
      key: 'actions',
      width: 150,
      render: (_, rec) => (
        <>
          <Button
            size="small"
            icon={<EditOutlined />}
            aria-label="Изменить актив"
            title="Изменить"
            onClick={() => {
              setEditing(rec);
              setModalOpen(true);
            }}
          />
          {isAdmin && (
            <Popconfirm title="Удалить актив?" onConfirm={() => remove(rec.id)}>
              <Button size="small" danger icon={<DeleteOutlined />} style={{ marginLeft: 8 }} aria-label="Удалить актив" title="Удалить" />
            </Popconfirm>
          )}
        </>
      ),
    });
  }

  const onTableChange = (pag, _filters, sorter) => {
    const patch = { page: pag.current, page_size: pag.pageSize };
    if (sorter && sorter.order && sorter.field != null) {
      patch.sort = sorter.field;
      patch.order = sorter.order === 'ascend' ? 'asc' : 'desc';
    } else {
      patch.sort = undefined;
      patch.order = undefined;
    }
    setQuery(patch);
  };

  return (
    <>
      <PageHeader
        title="ИТ-Активы"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'ИТ-Активы' }]}
      />
      <Card
        title="ИТ-Активы"
        extra={
        canWrite ? (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
          >
            Создать актив
          </Button>
        ) : null
      }
    >
      <Space wrap style={{ marginBottom: 16 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск по названию / инв. №"
          style={{ width: 260 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Select
          allowClear
          placeholder="Статус"
          style={{ width: 180 }}
          value={status}
          onChange={(v) => setQuery({ status: v, page: 1 })}
          options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
        />
        <Select
          allowClear
          placeholder="Категория"
          style={{ width: 180 }}
          value={category}
          onChange={(v) => setQuery({ category: v, page: 1 })}
          options={Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))}
        />
        <Space>
          <Switch checked={grouped} aria-label="Группировать по категории" onChange={setGrouped} />
          <span>Группировать по категории</span>
        </Space>
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          onClick={exportRows}
          title="Выгрузить текущие фильтры и сортировку в CSV (серверно, весь набор)"
        >
          Экспорт CSV
        </Button>
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={load} />
        </div>
      )}

      {grouped ? (
        <GroupedTable
          loading={loading}
          columns={columns
            .filter((c) => c.dataIndex !== 'category')
            .map(({ sorter: _s, sortOrder: _o, ...plain }) => plain)}
          rows={rows}
          groupKey={groupKeyAsset}
          groupLabel={groupLabelAsset}
          groupOrder={groupOrderAsset}
          groupTotals={groupTotals}
          onLoadGroup={showAllGroup}
          loadingGroup={loadingGroup}
          onRow={rowClickAsset}
        />
      ) : (
        <DataTable
          rowKey="id"
          loading={loading}
          dataSource={rows}
          columns={columns}
          onChange={onTableChange}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
          }}
          onRow={rowClickAsset}
        />
      )}

      <AssetModal
        open={modalOpen}
        asset={editing}
        onClose={() => setModalOpen(false)}
        onSaved={load}
      />
      <AssetsDrawer
        assetId={drawerId}
        canWrite={canWrite}
        onClose={() => setDrawerId(null)}
      />
      </Card>
    </>
  );
}