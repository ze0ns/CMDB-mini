import {
  ThunderboltOutlined,
  DeleteOutlined,
  LinkOutlined,
  EditOutlined,
  PlusOutlined,
  RadarChartOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';

// Слот/цвет картриджа — метки для чипов (enum значения бэкенда).
const COLOR_META = {
  k: { label: 'Чёрный (K)', color: 'default' },
  c: { label: 'Голубой (C)', color: 'cyan' },
  m: { label: 'Пурпурный (M)', color: 'magenta' },
  y: { label: 'Жёлтый (Y)', color: 'gold' },
  mono: { label: 'Моно', color: 'geekblue' },
  waste: { label: 'Отработанный тонер', color: 'volcano' },
};
const COLOR_OPTIONS = Object.entries(COLOR_META).map(([value, m]) => ({
  value,
  label: m.label,
}));

function ColorTag({ color }) {
  const m = COLOR_META[color] || { label: color, color: 'default' };
  return <Tag color={m.color}>{m.label}</Tag>;
}

// ---------------------------------------------------------------------------
// Вкладка 1: модели картриджей + матрица совместимости
// ---------------------------------------------------------------------------
function CartModelsTab({ cart, mfpModels, canWrite, isAdmin, refreshAll }) {
  const { message } = AntdApp.useApp();
  const { loading, error, reload } = cart;
  const models = cart.data || [];

  const [formState, setFormState] = useState({ open: false, model: null });
  const [compatFor, setCompatFor] = useState(null); // CartModelOut | null

  const onDelete = async (id) => {
    try {
      await api(`/api/cart-models/${id}`, { method: 'DELETE' });
      message.success('Модель удалена');
      reload();
    } catch (e) {
      message.error(e.message);
    }
  };

  const columns = useMemo(
    () => [
      { title: 'Модель', dataIndex: 'model', sorter: (a, b) => a.model.localeCompare(b.model) },
      { title: 'Производитель', dataIndex: 'manufacturer', render: (v) => v || '—' },
      { title: 'Слот/цвет', dataIndex: 'color', render: (v) => <ColorTag color={v} /> },
      {
        title: 'Ресурс, стр.',
        dataIndex: 'resource_pages',
        render: (v) => (v ? v.toLocaleString('ru-RU') : '—'),
      },
      {
        title: 'Совместимость',
        dataIndex: 'mfp_models',
        render: (list, r) => {
          const tag = list.length ? (
            <Tooltip title={list.map((m) => m.display).join(', ')}>
              <Tag>{list.length} мод. МФУ</Tag>
            </Tooltip>
          ) : (
            <Tag color="orange">не задана</Tag>
          );
          if (!canWrite) return tag;
          return (
            <span
              style={{ cursor: 'pointer' }}
              role="presentation"
              onClick={(e) => {
                e.stopPropagation();
                setCompatFor(r);
              }}
            >
              {tag}
            </span>
          );
        },
      },
      {
        title: 'Единиц (склад/в работе)',
        key: 'units',
        render: (_, r) => `${r.units_total} (${r.units_in_stock}/${r.units_in_use})`,
      },
      {
        title: 'Активна',
        dataIndex: 'active',
        render: (v) => (v ? <Tag color="green">да</Tag> : <Tag>нет</Tag>),
      },
      canWrite && {
        title: 'Действия',
        key: 'actions',
        width: 170,
        render: (_, r) => (
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Space size={4}>
              <Button
                size="small"
                type="text"
                icon={<EditOutlined />}
                aria-label={`Изменить модель ${r.model}`}
                onClick={() => setFormState({ open: true, model: r })}
              />
              <Tooltip title="Совместимость с моделями МФУ">
                <Button
                  size="small"
                  type="text"
                  icon={<LinkOutlined />}
                  aria-label={`Совместимость модели ${r.model}`}
                  onClick={() => setCompatFor(r)}
                />
              </Tooltip>
              {isAdmin && (
                <Popconfirm
                  title={`Удалить модель ${r.model}?`}
                  okText="Удалить"
                  onConfirm={() => onDelete(r.id)}
                >
                  <Button size="small" danger type="text" aria-label={`Удалить модель ${r.model}`} icon={<DeleteOutlined />} />
                </Popconfirm>
              )}
            </Space>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canWrite, isAdmin],
  );

  return (
    <>
      <Space style={{ marginBottom: 12 }} wrap>
        {canWrite && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setFormState({ open: true, model: null })}>
            Создать модель
          </Button>
        )}
        <Button onClick={reload}>Обновить</Button>
      </Space>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="id"
          columns={columns.filter(Boolean)}
          dataSource={models}
          loading={loading}
          pagination={false}
          emptyText="Нет моделей картриджей — создайте первую"
        />
      )}

      <CartModelFormModal
        state={formState}
        onClose={() => setFormState({ open: false, model: null })}
        onSaved={() => {
          setFormState({ open: false, model: null });
          refreshAll();
        }}
      />
      <CompatDrawer
        key={compatFor?.id ?? 'none'}
        model={compatFor}
        mfpModels={mfpModels}
        canWrite={canWrite}
        isAdmin={isAdmin}
        refreshAll={refreshAll}
        onClose={() => setCompatFor(null)}
        onSaved={() => {
          setCompatFor(null);
          refreshAll();
        }}
      />
    </>
  );
}

function CartModelFormModal({ state, onClose, onSaved }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const editing = !!state.model;

  const open = state.open;
  const initial = state.model || {};
  const key = `${open}-${initial.id ?? 'new'}`;

  const submit = async () => {
    setSaving(true);
    try {
      const v = await form.validateFields();
      const body = {
        model: v.model,
        color: v.color,
        manufacturer: v.manufacturer || undefined,
        resource_pages: v.resource_pages ?? undefined,
      };
      if (editing) {
        await api(`/api/cart-models/${initial.id}`, {
          method: 'PATCH',
          body: { ...body, active: v.active },
        });
        message.success('Модель обновлена');
      } else {
        await api('/api/cart-models', { method: 'POST', body });
        message.success('Модель создана');
      }
      onSaved();
    } catch (e) {
      if (e?.errorFields) return; // ошибки валидации полей
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      key={key}
      open={open}
      title={editing ? `Модель ${initial.model}` : 'Новая модель картриджа'}
      okText={editing ? 'Сохранить' : 'Создать'}
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          model: initial.model,
          color: initial.color || 'mono',
          manufacturer: initial.manufacturer,
          resource_pages: initial.resource_pages,
          active: initial.active !== false,
        }}
      >
        <Form.Item name="model" label="Модель (TK-…)" rules={[{ required: true, message: 'Укажите модель' }]}>
          <Input maxLength={64} placeholder="TK-1140" />
        </Form.Item>
        <Form.Item name="color" label="Слот/цвет" rules={[{ required: true }]}>
          <Select options={COLOR_OPTIONS} />
        </Form.Item>
        <Form.Item name="manufacturer" label="Производитель">
          <Input maxLength={64} placeholder="Kyocera (ориг.) или совместимый" />
        </Form.Item>
        <Form.Item
          name="resource_pages"
          label="Паспортный ресурс, страниц"
          extra="Значение из спецификации производителя; используется для оценки расхода"
        >
          <InputNumber min={1} max={10000000} style={{ width: '100%' }} placeholder="напр. 15000" />
        </Form.Item>
        {editing && (
          <Form.Item name="active" label="Активна (доступна для заявок и единиц)" valuePropName="checked">
            <Switch />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

function CompatDrawer({ model, mfpModels, canWrite, isAdmin, onClose, onSaved, refreshAll }) {
  const { message } = AntdApp.useApp();
  const [selected, setSelected] = useState(null); // null = не инициализирован
  const [saving, setSaving] = useState(false);
  const [suggestions, setSuggestions] = useState(null);
  const [newMfp, setNewMfp] = useState('');
  const [adding, setAdding] = useState(false);

  const open = !!model;
  const ids = selected ?? (model ? model.mfp_models.map((m) => m.id) : []);
  const options = mfpModels.map((m) => ({
    value: m.id,
    label: `${m.display} — ${m.canonical} (${m.mfp_count} устр.)`,
  }));

  const addMfp = async () => {
    const display = newMfp.trim();
    if (!display) return;
    setAdding(true);
    try {
      const created = await api('/api/mfp-models', { method: 'POST', body: { display } });
      setSelected([...ids, created.id]);
      setNewMfp('');
      message.success(`Модель «${created.display}» заведена в реестр и выбрана в матрице`);
      refreshAll();
    } catch (e) {
      message.error(e.message);
    } finally {
      setAdding(false);
    }
  };

  const suggest = async () => {
    try {
      const s = await api(`/api/cart-models/${model.id}/suggest-compat`);
      setSuggestions(s);
      if (!s.length) message.info('Подсказок нет — правила серий не попали в реестр');
    } catch (e) {
      message.error(e.message);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/cart-models/${model.id}/compat`, {
        method: 'PUT',
        body: { mfp_model_ids: ids },
      });
      message.success('Матрица совместимости сохранена');
      onSaved();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      width={520}
      title={model ? `Совместимость: ${model.model}` : ''}
      onClose={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        Установка картриджа этой модели разрешена только на перечисленные модели
        МФУ (жёсткая проверка при установке). Если нужной модели МФУ нет в
        списке — заведите её здесь же (кнопка «Завести»), она сразу попадёт в
        матрицу. Подсказки по сериям — эвристика, сверяйте с каталогом
        производителя.
      </Typography.Paragraph>
      <Select
        mode="multiple"
        style={{ width: '100%', marginBottom: 12 }}
        placeholder={mfpModels.length ? 'Модели МФУ' : 'Реестр пуст — заведите модель ниже'}
        disabled={!canWrite}
        value={ids}
        onChange={(v) => setSelected(v)}
        options={options}
        optionFilterProp="label"
      />
      {canWrite && (
        <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
          <Input
            placeholder="Нужной модели МФУ нет в реестре? Например: Kyocera TASKalfa 8335ci"
            aria-label="Новая модель МФУ"
            maxLength={128}
            value={newMfp}
            onChange={(e) => setNewMfp(e.target.value)}
            onPressEnter={addMfp}
          />
          <Button icon={<PlusOutlined />} loading={adding} disabled={!newMfp.trim()} onClick={addMfp}>
            Завести
          </Button>
        </Space.Compact>
      )}
      {isAdmin && !!suggestions?.length && (
        <Space wrap style={{ marginBottom: 12 }}>
          {suggestions.map((s) => (
            <Tag
              key={s.mfp_model_id}
              color="blue"
              style={{ cursor: canWrite ? 'pointer' : 'default' }}
              onClick={() => setSelected([...ids, s.mfp_model_id])}
            >
              + {s.display} ({s.reason})
            </Tag>
          ))}
        </Space>
      )}
      <Space wrap>
        {/* M-5 (аудит): подсказки — ADMIN-only эндпоинт (эвристика «не истина»);
            кнопка для инженера ловила бы гарантированный 403 */}
        {isAdmin && (
          <Button icon={<ThunderboltOutlined />} disabled={!model} onClick={suggest}>
            Подсказать по серии
          </Button>
        )}
        {canWrite && (
          <Button type="primary" loading={saving} onClick={save}>
            Сохранить матрицу
          </Button>
        )}
      </Space>
    </Drawer>
  );
}

// ---------------------------------------------------------------------------
// Вкладка 2: канонические модели МФУ + discover
// ---------------------------------------------------------------------------
function MfpModelsTab({ mfp, refreshAll, isAdmin, canWrite }) {
  const { message } = AntdApp.useApp();
  const { loading, error, reload } = mfp;
  const models = mfp.data || [];

  const [rename, setRename] = useState(null); // MfpModelOut | null
  const [discover, setDiscover] = useState(null); // items | null

  const runDiscover = async (apply) => {
    try {
      const items = await api(`/api/mfp-models/discover?apply=${apply ? 'true' : 'false'}`, {
        method: 'POST',
        body: {},
      });
      if (apply) {
        message.success('Реестр моделей МФУ обновлён по живым данным');
        setDiscover(null);
        refreshAll();
      } else {
        setDiscover(items);
      }
    } catch (e) {
      message.error(e.message);
    }
  };

  const onDelete = async (id) => {
    try {
      await api(`/api/mfp-models/${id}`, { method: 'DELETE' });
      message.success('Модель МФУ удалена');
      refreshAll();
    } catch (e) {
      message.error(e.message);
    }
  };

  const columns = useMemo(
    () => [
      { title: 'Модель (отображение)', dataIndex: 'display' },
      { title: 'Канон', dataIndex: 'canonical', render: (v) => <Typography.Text code>{v}</Typography.Text> },
      {
        title: 'Устройств',
        dataIndex: 'mfp_count',
        render: (v) => (v ? <Tag color="green">{v}</Tag> : <Tag>0</Tag>),
      },
      {
        title: 'Сырые варианты (aliases)',
        dataIndex: 'aliases',
        render: (a) => {
          const keys = Object.keys(a || {});
          if (!keys.length) return '—';
          return (
            <Tooltip title={keys.join(' | ')}>
              <Tag>{keys.length}</Tag>
            </Tooltip>
          );
        },
      },
      {
        title: 'Совместимых моделей картриджей',
        dataIndex: 'cart_models_count',
        render: (v) => (v ? <Tag color="blue">{v}</Tag> : <Tag color="orange">0</Tag>),
      },
      isAdmin && {
        title: 'Действия',
        key: 'actions',
        width: 120,
        render: (_, r) => (
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Space size={4}>
              <Button size="small" type="text" icon={<EditOutlined />} aria-label={`Переименовать ${r.display}`} onClick={() => setRename(r)} />
              <Popconfirm title={`Удалить модель «${r.display}»?`} okText="Удалить" onConfirm={() => onDelete(r.id)}>
                <Button size="small" type="text" danger aria-label={`Удалить модель МФУ ${r.display}`} icon={<DeleteOutlined />} />
              </Popconfirm>
            </Space>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isAdmin],
  );

  return (
    <>
      <Space style={{ marginBottom: 12 }} wrap>
        {canWrite && (
          <Button icon={<PlusOutlined />} onClick={() => setRename({ id: null, display: '', canonical: '' })}>
            Добавить модель
          </Button>
        )}
        {isAdmin && (
          <Button icon={<RadarChartOutlined />} onClick={() => runDiscover(false)}>
            Найти по живым данным
          </Button>
        )}
        <Button onClick={reload}>Обновить</Button>
      </Space>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <DataTable
          rowKey="id"
          columns={columns.filter(Boolean)}
          dataSource={models}
          loading={loading}
          pagination={false}
          emptyText="Реестр пуст — воспользуйтесь «Найти по живым данным»"
        />
      )}

      <RenameMfpModal
        model={rename}
        onClose={() => setRename(null)}
        onSaved={() => {
          setRename(null);
          refreshAll();
        }}
      />
      <Modal
        open={!!discover}
        title="Модели МФУ в живых данных"
        width={640}
        footer={
          isAdmin && (
            <Space>
              <Button onClick={() => setDiscover(null)}>Закрыть</Button>
              <Button type="primary" onClick={() => runDiscover(true)}>
                Применить (завести канон)
              </Button>
            </Space>
          )
        }
        onCancel={() => setDiscover(null)}
      >
        <DataTable
          rowKey="canonical"
          size="small"
          pagination={false}
          dataSource={discover || []}
          columns={[
            { title: 'Сырое значение (attr model)', dataIndex: 'raw' },
            { title: 'Канон', dataIndex: 'canonical', render: (v) => <Typography.Text code>{v}</Typography.Text> },
            { title: 'Устройств', dataIndex: 'count' },
            {
              title: 'Статус',
              dataIndex: 'mapped',
              render: (v) => (v ? <Tag color="green">в реестре</Tag> : <Tag color="orange">не заведена</Tag>),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
          Кириллические/пробельные варианты схлопываются в один канон и
          сохраняются в aliases — жёсткая совместимость оперирует только каноном.
        </Typography.Paragraph>
      </Modal>
    </>
  );
}

function RenameMfpModal({ model, onClose, onSaved }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  if (!model) return null;
  const isNew = model.id === null;

  const submit = async () => {
    setSaving(true);
    try {
      const v = await form.validateFields();
      if (isNew) {
        await api('/api/mfp-models', { method: 'POST', body: { display: v.display, canonical: v.canonical || undefined } });
        message.success('Модель МФУ добавлена');
      } else {
        await api(`/api/mfp-models/${model.id}`, {
          method: 'PATCH',
          body: { display: v.display, canonical: v.canonical || undefined },
        });
        message.success('Модель обновлена');
      }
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
      title={isNew ? 'Новая модель МФУ' : `Модель: ${model.display}`}
      okText={isNew ? 'Добавить' : 'Сохранить'}
      confirmLoading={saving}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={{ display: model.display, canonical: model.canonical }}>
        <Form.Item name="display" label="Отображаемое имя" rules={[{ required: true, message: 'Укажите имя' }]}>
          <Input maxLength={128} placeholder="Kyocera TASKalfa 2554ci" />
        </Form.Item>
        <Form.Item
          name="canonical"
          label="Канон (латиница, дефисы)"
          extra="Пусто — вычислится из имени. Меняйте аккуратно: на канон опирается совместимость"
        >
          <Input maxLength={64} placeholder="taskalfa-2554ci" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
export default function CartModels() {
  useDocumentTitle('Модели картриджей');
  const { canWrite, isAdmin } = useAuth();

  const cartList = useAsyncList((signal) => api('/api/cart-models', { signal }), [], { initial: [] });
  const mfpList = useAsyncList((signal) => api('/api/mfp-models', { signal }), [], { initial: [] });
  const refreshAll = () => {
    cartList.reload();
    mfpList.reload();
  };

  return (
    <>
      <PageHeader
        title="Модели картриджей"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Модели картриджей' }]}
      />
      <Tabs
        defaultActiveKey="cart"
        items={[
          {
            key: 'cart',
            label: 'Модели картриджей',
            children: (
              <CartModelsTab
                cart={cartList}
                mfpModels={mfpList.data || []}
                canWrite={canWrite}
                isAdmin={isAdmin}
                refreshAll={refreshAll}
              />
            ),
          },
          {
            key: 'mfp',
            label: 'Модели МФУ (канон)',
            children: (
              <MfpModelsTab
                mfp={mfpList}
                isAdmin={isAdmin}
                canWrite={canWrite}
                refreshAll={refreshAll}
              />
            ),
          },
        ]}
      />
    </>
  );
}
