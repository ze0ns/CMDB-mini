import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  NumberOutlined,
  SyncOutlined,
  UndoOutlined,
  PlusOutlined,
  SaveOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  ColorPicker,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import DataTable from '../../components/DataTable';
import useLeaveGuard from '../../hooks/useLeaveGuard';
import SearchSelect from '../../components/SearchSelect';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDocumentTitle from '../../hooks/useDocumentTitle';
import { fmtDateTime } from '../../lib/format';
import { bootstrapLifecycle } from '../../lifecycle';
import { CI_QR_FIELD_OPTIONS } from '../../qrFields';

// ---------------------------------------------------------------------------
// Загрузка одной карточки настроек (R0-3, D3): GET с повтором и запрет PUT,
// пока значения не загружены — иначе сбой GET + «Сохранить» затирал бы
// реальную конфигурацию пустой формой. Реализована поверх useAsyncList (R1-2).
// ---------------------------------------------------------------------------
function useSettingsLoader(url, form) {
  const { data, loading, error, reload: retry } = useAsyncList(
    (signal) => api(url, { signal }),
    [url],
    { initial: null },
  );
  useEffect(() => {
    if (data) form.setFieldsValue(data);
  }, [data, form]);
  return { loading, error, loaded: data !== null, retry };
}

// ---------------------------------------------------------------------------
// Настройки Zabbix (ТЗ 4.3)
// ---------------------------------------------------------------------------
function ZabbixCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  // R4-4: типы КЕ для Select «тип по умолчанию» (раньше — свободный текст)
  const { data: zTypes } = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/zabbix',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/zabbix', { method: 'PUT', body: values });
      message.success('Настройки Zabbix сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Zabbix
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
        form={form}
        layout="vertical"
        onValuesChange={() => setDirty(true)}
        onFinish={onFinish}
    >
        <Form.Item
          name="url"
          label="URL API"
          // R4-4: url-native инпут + форматная проверка (бэкенд требует HTTPS)
          rules={[
            { required: true, message: 'Укажите URL' },
            { type: 'url', message: 'Некорректный URL' },
          ]}
          extra="Только HTTPS. http:// вызывают редирект 301 и ошибку 412."
        >
          <Input type="url" placeholder="https://zabbix.example.local/api_jsonrpc.php" />
        </Form.Item>
        <Form.Item
          name="api_token"
          label="API-токен (*** — не изменять)"
          rules={[{ required: true, message: 'Укажите токен' }]}
        >
          <Input.Password autoComplete="off" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="sync_interval_hours" label="Интервал синхронизации, ч" style={{ flex: 1 }}>
            <InputNumber min={1} max={24} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="alarm_poll_seconds" label="Опрос аварий, сек" style={{ flex: 1 }}>
            <InputNumber min={10} max={3600} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        {/* R4-4: code типа — Select из справочника типов, не свободный текст */}
        <Form.Item name="default_type_code" label="Тип КЕ по умолчанию для импорта">
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="server"
            options={(zTypes ?? []).map((t) => ({ value: t.code, label: `${t.name} (${t.code})` }))}
          />
        </Form.Item>
        <Form.Item name="enabled" label="Автосинхронизация включена" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={!loaded}
        >
          Сохранить
        </Button>
      </Form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Сопоставление «узел сети Zabbix -> ИТ-Актив» (правила по имени узла)
// ---------------------------------------------------------------------------
function ZabbixMappingCard() {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const { isAdmin } = useAuth();
  const [pattern, setPattern] = useState('');
  const [assetId, setAssetId] = useState(undefined);
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);

  // R1-2: abort+seq-guard; R2-2: список активов (page_size=200) больше не
  // тянем — пикер ищет на сервере, имя актива в таблице приходит из API.
  const { data: view, loading, error, reload: load } = useAsyncList(
    (signal) => api('/api/admin/integrations/zabbix/mappings', { signal }),
    [],
    { initial: [] },
  );
  const rules = view ?? [];

  const addRule = async () => {
    if (!pattern.trim() || !assetId) {
      message.warning('Укажите маску имени узла и ИТ-актив');
      return;
    }
    setSaving(true);
    try {
      await api('/api/admin/integrations/zabbix/mappings', {
        method: 'POST',
        body: {
          pattern: pattern.trim(),
          asset_id: assetId,
          comment: comment.trim() || null,
        },
      });
      message.success('Правило добавлено');
      setPattern('');
      setAssetId(undefined);
      setComment('');
      load();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const removeRule = async (id) => {
    try {
      await api(`/api/admin/integrations/zabbix/mappings/${id}`, { method: 'DELETE' });
      message.success('Правило удалено');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const columns = [
    { title: 'Маска имени узла', dataIndex: 'pattern' },
    {
      title: 'ИТ-Актив',
      key: 'asset',
      render: (_, r) => `#${r.asset_id} ${r.asset_name || ''}`,
    },
    {
      title: 'Комментарий',
      dataIndex: 'comment',
      render: (v) => v || '—',
    },
  ];
  if (isAdmin) {
    columns.push({
      title: '',
      key: 'actions',
      width: 64,
      render: (_, r) => (
        <Popconfirm title="Удалить правило?" onConfirm={() => removeRule(r.id)}>
          <Button size="small" danger icon={<DeleteOutlined />} aria-label="Удалить правило" title="Удалить" />
        </Popconfirm>
      ),
    });
  }

  return (
    <Card title="Сопоставление «узел сети → ИТ-Актив»" loading={loading} style={{ marginTop: 16 }}>
      <Typography.Paragraph type="secondary">
        При каждой синхронизации Zabbix узлы сети, имя которых совпадает с маской
        (поддерживается символ «*», либо ищется как подстрока), автоматически
        включаются в ИТ-актив. В карточке актива отображаются данные узла и его
        критичные аварии (High/Disaster).
      </Typography.Paragraph>
      {isAdmin && (
        <Space.Compact block style={{ marginBottom: 12 }}>
          <Input
            allowClear
            placeholder="Маска имени узла, напр. srv-orders-*"
            style={{ flex: 3 }}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onPressEnter={addRule}
          />
          <SearchSelect
            url="/api/it-assets"
            label={(a) => `#${a.id} ${a.name}`}
            placeholder="ИТ-Актив — поиск по названию"
            aria-label="ИТ-Актив для правила"
            style={{ flex: 3 }}
            value={assetId}
            onChange={setAssetId}
          />
          <Input
            placeholder="Комментарий"
            style={{ flex: 2 }}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <Button
            type="primary"
            icon={<PlusOutlined />}
            loading={saving}
            disabled={!pattern.trim() || !assetId}
            onClick={addRule}
          >
            Добавить
          </Button>
        </Space.Compact>
      )}
      {error ? (
        <ErrorState error={error} onRetry={load} />
      ) : (
        <DataTable
          size="small"
          rowKey="id"
          dataSource={rules}
          pagination={false}
          columns={columns}
          emptyText="Правила не заданы"
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Настройки Active Directory (ТЗ 4.4)
// ---------------------------------------------------------------------------
function AdCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/ad',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/ad', { method: 'PUT', body: values });
      message.success('Настройки AD сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Active Directory (LDAP)
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
        form={form}
        layout="vertical"
        onValuesChange={() => setDirty(true)}
        onFinish={onFinish}
    >
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item
            name="server"
            label="Сервер"
            style={{ flex: 2 }}
            rules={[{ required: true, message: 'Укажите сервер' }]}
          >
            <Input placeholder="ldaps://ad.example.local" />
          </Form.Item>
          <Form.Item name="use_ssl" label="SSL" valuePropName="checked" style={{ flex: 1 }}>
            <Switch />
          </Form.Item>
        </Space>
        <Form.Item name="base_dn" label="Base DN">
          <Input placeholder="DC=example,DC=local" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item
            name="users_base_dn"
            label="Base DN сотрудников (objectClass=user)"
            style={{ flex: 2 }}
          >
            <Input placeholder="OU=Users,DC=example,DC=local (пусто — как Base DN)" />
          </Form.Item>
          <Form.Item
            name="users_filter"
            label="Доп. фильтр сотрудников"
            style={{ flex: 1 }}
          >
            <Input placeholder="(department=ИТ)" />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="bind_dn" label="Bind DN" style={{ flex: 2 }}>
            <Input placeholder="CN=svc-cmdb,OU=Service,DC=example,DC=local" />
          </Form.Item>
          <Form.Item name="bind_password" label="Пароль (*** — не изменять)" style={{ flex: 1 }}>
            <Input.Password autoComplete="off" />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="sync_hour" label="Час синхронизации (UTC)" style={{ flex: 1 }}>
            <InputNumber min={0} max={23} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="stale_days" label="Устаревание пароля, дней" style={{ flex: 1 }}>
            <InputNumber min={1} max={720} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="page_size" label="Размер страницы" style={{ flex: 1 }}>
            <InputNumber min={100} max={5000} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        <Form.Item name="enabled" label="Автосинхронизация включена" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={!loaded}
        >
          Сохранить
        </Button>
      </Form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Настройки аутентификации (ТЗ 7.3)
// ---------------------------------------------------------------------------
function AuthCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/auth',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/auth', { method: 'PUT', body: values });
      message.success('Настройки аутентификации сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const authMode = Form.useWatch('auth_mode', form);

  return (
    <Card title={<Space size={8}>Аутентификация
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
        form={form}
        layout="vertical"
        onValuesChange={() => setDirty(true)}
        onFinish={onFinish}
    >
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="auth_mode" label="Режим" style={{ flex: 1 }}>
            <Select
              options={[
                { value: 'local', label: 'локальные пароли' },
                { value: 'ldap', label: 'корпоративный домен (LDAP)' },
              ]}
            />
          </Form.Item>
          <Form.Item name="default_role" label="Роль для новых LDAP-пользователей" style={{ flex: 1 }}>
            <Select
              options={[
                { value: 'viewer', label: 'Хелпдеск (читатель)' },
                { value: 'engineer', label: 'Инженер ИТ (редактор)' },
                { value: 'admin', label: 'Администратор' },
              ]}
            />
          </Form.Item>
        </Space>

        {authMode === 'ldap' && (
          <>
            <Space size="middle" style={{ display: 'flex' }}>
              <Form.Item name="ldap_server" label="LDAP-сервер" style={{ flex: 2 }}>
                <Input placeholder="ad.example.local" />
              </Form.Item>
              <Form.Item name="ldap_port" label="Порт" style={{ flex: 1 }}>
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
              <Form.Item name="ldap_use_ssl" label="SSL" valuePropName="checked" style={{ flex: 1 }}>
                <Switch />
              </Form.Item>
            </Space>
            <Form.Item name="ldap_base_dn" label="Base DN">
              <Input placeholder="DC=example,DC=local" />
            </Form.Item>
            <Form.Item name="ldap_user_filter" label="Фильтр пользователей">
              <Input placeholder="(&(objectClass=user)(sAMAccountName={username}))" />
            </Form.Item>
            <Space size="middle" style={{ display: 'flex' }}>
              <Form.Item name="ldap_bind_dn" label="Bind DN" style={{ flex: 2 }}>
                <Input />
              </Form.Item>
              <Form.Item
                name="ldap_bind_password"
                label="Пароль (*** — не изменять)"
                style={{ flex: 1 }}
              >
                <Input.Password autoComplete="off" />
              </Form.Item>
            </Space>
          </>
        )}

        <Form.Item
          name="allow_dev_header"
          label="Dev-заголовок X-Username (только dev; нужен AUTH_ALLOW_DEV_HEADER=true)"
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={!loaded}
        >
          Сохранить
        </Button>
      </Form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Реквизиты организации (для печатного акта приёма-передачи)
// ---------------------------------------------------------------------------
function OrgCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/org',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/org', { method: 'PUT', body: values });
      message.success('Реквизиты организации сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>Организация (для актов)
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
        form={form}
        layout="vertical"
        onValuesChange={() => setDirty(true)}
        onFinish={onFinish}
    >
        <Form.Item name="organization" label="Наименование организации">
          <Input placeholder="ООО «Ромашка»" maxLength={256} />
        </Form.Item>
        <Form.Item name="city" label="Город">
          <Input placeholder="Москва" maxLength={128} />
        </Form.Item>
        <Form.Item
          name="basis"
          label="Основание по умолчанию"
          extra="Подставляется в акт при перемещении, если основание не указано вручную."
        >
          <Input placeholder="служебная записка" maxLength={2000} />
        </Form.Item>
        <Button
          type="primary"
          htmlType="submit"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={!loaded}
        >
          Сохранить
        </Button>
      </Form>
      )}
    </Card>
  );
}


// ---------------------------------------------------------------------------
// Инвентарные номера: шаблон генерации + выдача номеров по фильтру
// ---------------------------------------------------------------------------
function InventoryCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState(null);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/inventory',
    form,
  );
  // счётчик last_seq вне формы — только показатель
  const metaList = useAsyncList(
    (signal) => api('/api/admin/integrations/inventory', { signal }),
    [],
    { initial: null },
  );
  // типы КЕ для фильтра генерации
  const typesList = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  // локации (UI-справочники реестра) — фильтр генерации по локации
  const locMeta = useAsyncList((signal) => api('/api/ci/meta', { signal }), [], {
    initial: null,
  });
  const [genCount, setGenCount] = useState(50);
  const [genType, setGenType] = useState(undefined);
  const [genName, setGenName] = useState('');
  const [genLocation, setGenLocation] = useState(undefined);
  // Массовое заполнение поля: атрибут + значение под теми же фильтрами
  const [setFieldKey, setSetFieldKey] = useState(undefined);
  const [setValue, setSetValue] = useState('');
  const [setting, setSetting] = useState(false);
  const [fillResult, setFillResult] = useState(null);
  // P2: live-preview примера номера — сервер рендерит тем же кодом, что и выдача
  const tpl = Form.useWatch('template', form);
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!tpl) {
      setPreview(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      api(`/api/admin/integrations/inventory/preview?template=${encodeURIComponent(tpl)}`)
        .then((r) => setPreview(r))
        .catch(() => setPreview(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [tpl]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/inventory', {
        method: 'PUT',
        body: { template: values.template },
      });
      message.success('Шаблон инвентарных номеров сохранён');
      setDirty(false);
      metaList.reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const onGenerate = async () => {
    setGenerating(true);
    setResult(null);
    try {
      const r = await api('/api/admin/inventory/generate', {
        method: 'POST',
        body: {
          count: genCount || 50,
          type_code: genType || undefined,
          name_contains: genName.trim() || undefined,
          location: genLocation || undefined,
        },
      });
      setResult(r);
      if (r.assigned.length) message.success(`Сгенерировано: ${r.assigned.length}`);
      else message.info('Нет КЕ без инвентарного номера (под выбранный фильтр)');
      metaList.reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setGenerating(false);
    }
  };

  // Поля для массового заполнения: атрибуты типа (или всех типов, если
  // фильтр «Тип КЕ» пуст). Инвентарные номера исключены — для них есть
  // генератор со сквозным счётчиком и уникальностью.
  const fieldOptions = useMemo(() => {
    const all = typesList.data ?? [];
    const scope = genType ? all.filter((t) => t.code === genType) : all;
    const map = new Map();
    for (const t of scope) {
      for (const d of t.attribute_defs ?? []) {
        if (['inv', 'inv_no', 'inventory_no'].includes(d.key)) continue;
        if (!map.has(d.key)) map.set(d.key, `${d.label} (${d.key})`);
      }
    }
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
  }, [typesList.data, genType]);

  // при смене типа выбранный атрибут может исчезнуть из списка
  useEffect(() => {
    if (setFieldKey && !fieldOptions.some((o) => o.value === setFieldKey)) {
      setSetFieldKey(undefined);
    }
  }, [fieldOptions, setFieldKey]);

  const onSetField = async (dryRun) => {
    if (!setFieldKey) {
      message.warning('Выберите поле');
      return;
    }
    if (!setValue.trim()) {
      message.warning('Введите значение');
      return;
    }
    setSetting(true);
    setFillResult(null);
    try {
      const r = await api('/api/admin/inventory/set-field', {
        method: 'POST',
        body: {
          field: setFieldKey,
          value: setValue,
          type_code: genType || undefined,
          name_contains: genName.trim() || undefined,
          location: genLocation || undefined,
          dry_run: dryRun,
        },
      });
      setFillResult(r);
      if (!dryRun && r.updated) message.success(`Обновлено КЕ: ${r.updated}`);
      if (!dryRun && !r.updated && !r.failed?.length) {
        message.info('Нет КЕ, которым нужно установить значение');
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setSetting(false);
    }
  };

  return (
    <Card title={<Space size={8}>Инвентарные номера
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <>
<Form
            form={form}
            layout="vertical"
            onValuesChange={() => setDirty(true)}
            onFinish={onFinish}
        >
            <Form.Item
              name="template"
              label="Шаблон номера"
              extra={
                <>
                  Плейсхолдеры: {'{seq}'} / {'{seq:5}'} — порядковый номер
                  (обязателен), {'{yyyy} {yy} {mm} {dd}'} — дата, {'{type}'} —
                  код типа КЕ. Последний выданный порядковый номер:{' '}
                  <strong>{metaList.data?.last_seq ?? 0}</strong>.
                </>
              }
              rules={[
                { required: true, message: 'Укажите шаблон' },
                {
                  validator: (_, v) =>
                    (v || '').includes('{seq}') || /\{seq:\d{1,3}\}/.test(v || '')
                      ? Promise.resolve()
                      : Promise.reject(new Error('Шаблон обязан содержать {seq} или {seq:5}')),
                },
              ]}
            >
              <Input maxLength={128} placeholder="ИВ-{yyyy}-{seq:5}" />
            </Form.Item>
            {preview?.ok && (
              <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
                Пример: <Typography.Text code>{preview.example}</Typography.Text>
              </Typography.Paragraph>
            )}
            {preview && !preview.ok && (
              <Typography.Paragraph type="warning" style={{ marginTop: -8 }}>
                {preview.error}
              </Typography.Paragraph>
            )}
            <Button
              type="primary"
              htmlType="submit"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={!loaded}
            >
              Сохранить
            </Button>
          </Form>

          <Divider plain style={{ margin: '16px 0 12px' }}>
            Выдача номеров
          </Divider>
          <Typography.Text type="secondary">
            Номера получат КЕ без инвентарного номера; счётчик продолжается,
            занятые значения пропускаются. Перед выдачей сохраните шаблон.
          </Typography.Text>
          <Space wrap style={{ marginTop: 12 }}>
            <InputNumber
              min={1}
              max={2000}
              value={genCount}
              onChange={setGenCount}
              addonBefore="Сколько"
              aria-label="Сколько номеров выдать"
              style={{ width: 160 }}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Тип КЕ (все)"
              style={{ minWidth: 180 }}
              value={genType}
              onChange={setGenType}
              aria-label="Фильтр по типу КЕ"
              options={(typesList.data ?? []).map((t) => ({ value: t.code, label: t.name }))}
            />
            <Input
              allowClear
              placeholder="Имя КЕ содержит (опционально)"
              style={{ width: 230 }}
              value={genName}
              onChange={(e) => setGenName(e.target.value)}
              aria-label="Фильтр по имени КЕ"
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Локация (все)"
              style={{ minWidth: 180 }}
              value={genLocation}
              onChange={setGenLocation}
              aria-label="Фильтр по локации КЕ"
              options={(locMeta.data?.locations ?? []).map((l) => ({ value: l, label: l }))}
            />
            <Popconfirm
              title="Выдать инвентарные номера?"
              description="КЕ без номера получат следующий номер по шаблону."
              okText="Выдать"
              cancelText="Отмена"
              onConfirm={onGenerate}
            >
              <Button
                type="primary"
                danger
                icon={<NumberOutlined />}
                loading={generating}
                disabled={!loaded}
              >
                Сгенерировать
              </Button>
            </Popconfirm>
          </Space>
          {result && (
            <Alert
              type={result.assigned.length ? 'success' : 'info'}
              showIcon
              style={{ marginTop: 12 }}
              message={`Сгенерировано: ${result.assigned.length} (счётчик теперь ${result.last_seq})`}
              description={
                result.assigned.length ? (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {result.assigned.slice(0, 10).map((a) => (
                      <li key={a.ci_id}>
                        {a.ci_name} — {a.inventory_no}
                      </li>
                    ))}
                    {result.assigned.length > 10 ? (
                      <li>… ещё {result.assigned.length - 10}</li>
                    ) : null}
                  </ul>
                ) : (
                  'Нет КЕ без номера под выбранные фильтры.'
                )
              }
            />
          )}

          <Divider plain style={{ margin: '20px 0 12px' }}>
            Массовое заполнение поля
          </Divider>
          <Typography.Text type="secondary">
            Установить значение атрибута у всех КЕ под фильтрами выше (тип,
            имя, локация). Пустые фильтры — все КЕ. Значение приводится к типу
            атрибута (число, да/нет, дата <code>YYYY-MM-DD</code>, JSON,
            список). Инвентарные номера — только кнопкой «Сгенерировать».
          </Typography.Text>
          <Space wrap style={{ marginTop: 12 }}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Поле (атрибут)"
              style={{ minWidth: 240 }}
              value={setFieldKey}
              onChange={setSetFieldKey}
              aria-label="Поле для массового заполнения"
              options={fieldOptions}
            />
            <Input
              allowClear
              placeholder="Значение"
              style={{ width: 220 }}
              value={setValue}
              onChange={(e) => setSetValue(e.target.value)}
              aria-label="Значение поля"
            />
            <Button
              onClick={() => onSetField(true)}
              loading={setting}
              disabled={!loaded || !setFieldKey}
            >
              Предпросмотр
            </Button>
            <Popconfirm
              title="Заполнить поле у КЕ?"
              description="Значение будет установлено у всех КЕ под выбранными фильтрами."
              okText="Заполнить"
              cancelText="Отмена"
              onConfirm={() => onSetField(false)}
            >
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={setting}
                disabled={!loaded || !setFieldKey}
              >
                Заполнить
              </Button>
            </Popconfirm>
          </Space>
          {fillResult && (
            <Alert
              type={
                fillResult.failed.length
                  ? 'warning'
                  : fillResult.updated
                    ? 'success'
                    : 'info'
              }
              showIcon
              style={{ marginTop: 12 }}
              message={`${
                fillResult.dry_run ? 'Будет обновлено' : 'Обновлено'
              }: ${fillResult.updated} из ${fillResult.matched}${
                fillResult.skipped ? `, пропущено: ${fillResult.skipped}` : ''
              }${
                fillResult.failed.length
                  ? `, ошибок: ${fillResult.failed.length}`
                  : ''
              }`}
              description={
                fillResult.failed.length ? (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {fillResult.failed.slice(0, 5).map((f) => (
                      <li key={f.ci_id}>
                        {f.ci_name ?? `КЕ #${f.ci_id}`}: {f.error}
                      </li>
                    ))}
                  </ul>
                ) : fillResult.sample.length ? (
                  fillResult.sample.map((s) => s.ci_name).join(', ')
                ) : (
                  'Нет подходящих КЕ под фильтр.'
                )
              }
            />
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// QR-коды: какие поля КЕ кодируются в идентификационный QR (настройка `qr`)
// ---------------------------------------------------------------------------
function QrCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/qr',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/qr', {
        method: 'PUT',
        body: { fields: values.fields },
      });
      message.success('Настройки QR-кода сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={<Space size={8}>QR-коды
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
<Form
          form={form}
          layout="vertical"
          onValuesChange={() => setDirty(true)}
          onFinish={onFinish}
      >
          <Form.Item
            name="fields"
            label="Поля КЕ в QR-коде"
            extra="Порядок = порядок строк в QR. Можно ввести ключ любого атрибута (например, rack) и нажать Enter. Пустые значения не кодируются."
            rules={[{ required: true, message: 'Выберите хотя бы одно поле' }]}
          >
            <Select
              mode="tags"
              style={{ width: '100%' }}
              placeholder="ID, Имя, Тип, Инвентарный номер…"
              optionFilterProp="label"
              tokenSeparators={[',']}
              options={CI_QR_FIELD_OPTIONS}
            />
          </Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            icon={<SaveOutlined />}
            loading={saving}
            disabled={!loaded}
          >
            Сохранить
          </Button>
        </Form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Жизненные циклы: редактируемые подписи/цвета/порядок этапов (настройка
// `lifecycle`). Коды этапов (= значения enum) неизменяемы — правится витрина.
// ---------------------------------------------------------------------------
function LifecycleSection({ title, stages, setStages }) {
  const patch = (i, part) =>
    setStages((list) => list.map((s, k) => (k === i ? { ...s, ...part } : s)));
  const move = (i, dir) =>
    setStages((list) => {
      const j = i + dir;
      if (j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  return (
    <div style={{ marginBottom: 16 }}>
      <Typography.Text strong>{title}</Typography.Text>
      {stages.map((st, i) => (
        <div
          key={st.key}
          style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}
        >
          {/* P2: превью реально применимого цвета — hex ведёт ColorPicker */}
          <Tag
            color={st.color || 'default'}
            style={
              st.hex
                ? { background: st.hex, borderColor: st.hex, color: '#fff', marginInlineEnd: 0 }
                : { marginInlineEnd: 0 }
            }
          >
            {st.key}
          </Tag>
          <Input
            size="small"
            style={{ width: 220 }}
            value={st.label}
            maxLength={64}
            aria-label={`Название этапа ${st.key}`}
            onChange={(e) => patch(i, { label: e.target.value })}
          />
          <Input
            size="small"
            style={{ width: 130 }}
            value={st.color}
            maxLength={32}
            placeholder="цвет Tag"
            aria-label={`Цвет этапа ${st.key}`}
            onChange={(e) => patch(i, { color: e.target.value })}
          />
          <ColorPicker
            size="small"
            format="hex"
            disabledAlpha
            showText
            value={st.hex || undefined}
            title={`HEX-цвет этапа ${st.key}`}
            onChangeComplete={(c) => patch(i, { hex: c.toHexString() })}
          />
          <Switch
            size="small"
            checked={st.enabled !== false}
            aria-label={`Виден в формах: ${st.key}`}
            onChange={(v) => patch(i, { enabled: v })}
          />
          <Button
            size="small"
            type="text"
            icon={<ArrowUpOutlined />}
            disabled={i === 0}
            aria-label={`Поднять этап ${st.key}`}
            onClick={() => move(i, -1)}
          />
          <Button
            size="small"
            type="text"
            icon={<ArrowDownOutlined />}
            disabled={i === stages.length - 1}
            aria-label={`Опустить этап ${st.key}`}
            onClick={() => move(i, 1)}
          />
        </div>
      ))}
    </div>
  );
}

function CartLifecycleCard() {
  const { message } = AntdApp.useApp();
  const [saving, setSaving] = useState(false);
  const [cart, setCart] = useState(null);
  const cartRef = useRef(null);
  cartRef.current = cart;
  // «не сохранено» — сравнение витрины с загруженным снимком (паттерн LifecycleCard)
  const proj = (list) =>
    JSON.stringify(
      (list || []).map(({ key, label, color, hex, enabled }) => ({ key, label, color, hex, enabled })),
    );
  const snapRef = useRef(null);
  const dirty = !!cart && snapRef.current !== null && proj(cart) !== snapRef.current;
  useLeaveGuard(dirty);
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api('/api/admin/integrations/cart-lifecycle', { signal }),
    [],
    { initial: null },
  );

  useEffect(() => {
    if (data && !cart) {
      setCart(data.cart.map((st) => ({ ...st })));
      snapRef.current = proj(data.cart);
    }
  }, [data, cart]);

  const save = async () => {
    setSaving(true);
    try {
      const body = cartRef.current.map(({ key, label, color, hex, enabled }) => ({
        key,
        label,
        color,
        hex: hex || '',
        enabled,
      }));
      await api('/api/admin/integrations/cart-lifecycle', {
        method: 'PUT',
        body: { cart: body },
      });
      message.success('Статусы картриджей сохранены');
      snapRef.current = proj(cartRef.current);
      await bootstrapLifecycle(true); // витрина применится сразу, без F5
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title={
        <Space size={8}>
          Статусы картриджей
          {dirty && (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              не сохранено
            </Tag>
          )}
        </Space>
      }
      loading={loading || !cart}
      style={{ marginTop: 16 }}
    >
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        cart && (
          <>
            <Typography.Paragraph type="secondary">
              Коды статусов неизменны (они в автомате приёма/установки) —
              правятся подпись, цвет и порядок. Скрытый статус не предлагается
              при переводе, но старые записи с ним находятся фильтрами.
            </Typography.Paragraph>
            <LifecycleSection title="Картриджи (статусы)" stages={cart} setStages={setCart} />
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
              Сохранить статусы
            </Button>
          </>
        )
      )}
    </Card>
  );
}


function CartInventoryCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState(null);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/cart-inventory',
    form,
  );
  const metaList = useAsyncList(
    (signal) => api('/api/admin/integrations/cart-inventory', { signal }),
    [],
    { initial: null },
  );
  const modelsList = useAsyncList(
    (signal) => api('/api/cart-models?active=true', { signal }),
    [],
    { initial: [] },
  );
  const [genCount, setGenCount] = useState(50);
  const [genModel, setGenModel] = useState(undefined);
  // live-preview: сервер рендерит пример тем же кодом, что и выдача
  const tpl = Form.useWatch('template', form);
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!tpl) {
      setPreview(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      api(`/api/admin/integrations/cart-inventory/preview?template=${encodeURIComponent(tpl)}`)
        .then((r) => setPreview(r))
        .catch(() => setPreview(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [tpl]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/cart-inventory', {
        method: 'PUT',
        body: { template: values.template },
      });
      message.success('Шаблон инвентарных номеров картриджей сохранён');
      setDirty(false);
      metaList.reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const runGenerate = async (dryRun) => {
    setWorking(true);
    setResult(null);
    try {
      const r = await api('/api/admin/cart-inventory/generate', {
        method: 'POST',
        body: {
          count: genCount || 50,
          model_contains: genModel || undefined,
          dry_run: dryRun,
        },
      });
      setResult(r);
      if (dryRun) {
        message.info(
          r.assigned.length
            ? `Предпросмотр: будет выдано ${r.assigned.length} номеров`
            : 'Под фильтры не попал ни один картридж без номера',
        );
      } else if (r.assigned.length) {
        message.success(`Выдано: ${r.assigned.length}`);
      } else {
        message.info('Нет картриджей без инвентарного номера');
      }
      metaList.reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setWorking(false);
    }
  };

  return (
    <Card
      title={
        <Space size={8}>
          Инвентарные номера картриджей
          {dirty && (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              не сохранено
            </Tag>
          )}
        </Space>
      }
      loading={loading}
      style={{ marginTop: 16 }}
    >
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <>
          <Form
            form={form}
            layout="vertical"
            onValuesChange={() => setDirty(true)}
            onFinish={onFinish}
          >
            <Form.Item
              name="template"
              label="Шаблон номера"
              extra={
                <>
                  Отдельная лента-счётчик (не пересекается с номерами КЕ).
                  Плейсхолдеры: {'{seq}'} / {'{seq:5}'} — порядковый номер
                  (обязателен), {'{yyyy} {yy} {mm} {dd}'} — дата. Последний
                  выданный номер:{' '}
                  <strong>{metaList.data?.last_seq ?? 0}</strong>.
                </>
              }
              rules={[
                { required: true, message: 'Укажите шаблон' },
                {
                  validator: (_, v) =>
                    (v || '').includes('{seq}') || /\{seq:\d{1,3}\}/.test(v || '')
                      ? Promise.resolve()
                      : Promise.reject(new Error('Шаблон обязан содержать {seq} или {seq:5}')),
                },
              ]}
            >
              <Input maxLength={128} placeholder="КАРТ-{yyyy}-{seq:4}" />
            </Form.Item>
            {preview?.ok && (
              <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
                Пример: <Typography.Text code>{preview.example}</Typography.Text>
              </Typography.Paragraph>
            )}
            {preview && !preview.ok && (
              <Typography.Paragraph type="warning" style={{ marginTop: -8 }}>
                {preview.error}
              </Typography.Paragraph>
            )}
            <Button
              type="primary"
              htmlType="submit"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={!loaded}
            >
              Сохранить
            </Button>
          </Form>

          <Divider plain style={{ margin: '16px 0 12px' }}>
            Выдача номеров
          </Divider>
          <Typography.Text type="secondary">
            Номера получат картриджи без инвентарного номера; счётчик
            продолжается, занятые значения пропускаются. Перед выдачей
            сохраните шаблон.
          </Typography.Text>
          <Space wrap style={{ marginTop: 12 }}>
            <InputNumber
              min={1}
              max={2000}
              value={genCount}
              onChange={setGenCount}
              addonBefore="Сколько"
              aria-label="Сколько номеров выдать"
              style={{ width: 160 }}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Модель (все)"
              style={{ minWidth: 200 }}
              value={genModel}
              onChange={setGenModel}
              aria-label="Фильтр по модели картриджа"
              options={(modelsList.data ?? []).map((m) => ({
                value: m.model,
                label: `${m.model} · ${m.color}`,
              }))}
            />
            <Button
              icon={<SearchOutlined />}
              loading={working}
              disabled={!loaded}
              onClick={() => runGenerate(true)}
            >
              Предпросмотр выдачи
            </Button>
            <Popconfirm
              title="Выдать инвентарные номера картриджам?"
              description="Картриджи без номера получат следующий номер по шаблону."
              okText="Выдать"
              cancelText="Отмена"
              onConfirm={() => runGenerate(false)}
            >
              <Button
                type="primary"
                danger
                icon={<NumberOutlined />}
                loading={working}
                disabled={!loaded}
              >
                Выдать номера
              </Button>
            </Popconfirm>
          </Space>
          {result && (
            <Alert
              type={result.assigned.length ? 'success' : 'info'}
              showIcon
              style={{ marginTop: 12 }}
              message={`${result.dry_run ? 'Будет выдано' : 'Выдано'}: ${result.assigned.length}${
                result.dry_run ? '' : ` (счётчик теперь ${result.last_seq})`
              }`}
              description={
                result.assigned.length ? (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {result.assigned.slice(0, 10).map((a) => (
                      <li key={a.cartridge_id}>
                        {a.name} — {a.inv_no}
                      </li>
                    ))}
                    {result.assigned.length > 10 ? (
                      <li>… ещё {result.assigned.length - 10}</li>
                    ) : null}
                  </ul>
                ) : (
                  'Нет картриджей без номера под выбранные фильтры.'
                )
              }
            />
          )}
        </>
      )}
    </Card>
  );
}


function LifecycleCard() {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [saving, setSaving] = useState(false);
  const [ci, setCi] = useState(null);
  const [it, setIt] = useState(null);
  // save() читает свежие списки через ref: под jsdom зафиксирован кейс,
  // когда замыкание обработчика отстаёт от последнего коммита (в браузере
  // безвредно, но надёжнее опираться на ref)
  const ciRef = useRef(null);
  const itRef = useRef(null);
  ciRef.current = ci;
  itRef.current = it;
  // P1: «не сохранено» — сравнение витрины с загруженным снимком
  const proj = (list) =>
    JSON.stringify(
      (list || []).map(({ key, label, color, hex, enabled }) => ({ key, label, color, hex, enabled })),
    );
  const snapRef = useRef(null);
  const dirty = !!ci && snapRef.current !== null && `${proj(ci)}|${proj(it)}` !== snapRef.current;
  useLeaveGuard(dirty);
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api('/api/admin/integrations/lifecycle', { signal }),
    [],
    { initial: null },
  );

  useEffect(() => {
    if (data && !ci) {
      setCi(data.ci.map((st) => ({ ...st })));
      setIt(data.it.map((st) => ({ ...st })));
      snapRef.current = `${proj(data.ci)}|${proj(data.it)}`;
    }
  }, [data, ci]);

  const resetDefaults = async () => {
    try {
      const d = await api('/api/admin/integrations/lifecycle/defaults');
      setCi(d.ci.map((st) => ({ ...st })));
      setIt(d.it.map((st) => ({ ...st })));
    } catch (e) {
      message.error(e.message);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      // order не отправляем: порядок = позиция в списке (бэк нормализует)
      const trim = (list) =>
        list.map(({ key, label, color, hex, enabled }) => ({ key, label, color, hex, enabled }));
      await api('/api/admin/integrations/lifecycle', {
        method: 'PUT',
        body: { ci: trim(ciRef.current), it: trim(itRef.current) },
      });
      message.success('Этапы жизненного цикла сохранены');
      snapRef.current = `${proj(ciRef.current)}|${proj(itRef.current)}`;
      await bootstrapLifecycle(true); // витрина применится сразу, без F5
      reload();
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title={
        <Space size={8}>
          Этапы жизненного цикла
          {dirty && (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              не сохранено
            </Tag>
          )}
        </Space>
      }
      loading={loading || !ci}
      style={{ marginTop: 16 }}
    >
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        ci && (
          <>
            <Typography.Paragraph type="secondary">
              Настройка не меняет коды этапов (они в данных) — правятся
              подпись, цвет и порядок. Скрытый этап не предлагается в формах,
              но старые записи с ним находятся фильтрами.
            </Typography.Paragraph>
            <LifecycleSection title="КЕ (статусы)" stages={ci} setStages={setCi} />
            <LifecycleSection title="ИТ-Активы (статусы)" stages={it} setStages={setIt} />
            <Space wrap>
              <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
                Сохранить этапы
              </Button>
              <Button icon={<UndoOutlined />} onClick={resetDefaults}>
                К значениям по умолчанию
              </Button>
            </Space>
          </>
        )
      )}
    </Card>
  );
}

function CartPagesCard() {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { loading, error, loaded, retry } = useSettingsLoader(
    '/api/admin/integrations/cart-pages',
    form,
  );

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/cart-pages', { method: 'PUT', body: values });
      message.success('Настройки счётчика страниц сохранены');
      setDirty(false);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await api('/api/admin/integrations/cart-pages/sync', { method: 'POST' });
      if (r.status === 'success') {
        message.success(`Страницы: обновлено ${r.updated ?? 0}, без счётчика ${r.missing ?? 0}`);
      } else if (r.status === 'skipped') {
        message.info(`Пропущено: ${r.message || 'источник недоступен'}`);
      } else {
        message.error(`Ошибка: ${r.message || 'синхронизация'}`);
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <Card title={<Space size={8}>Zabbix: страницы печати
            {dirty && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                не сохранено
              </Tag>
            )}</Space>} loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <>
          <Typography.Paragraph type="secondary">
            Раз в цикл снимать lastvalue счётчика страниц (Zabbix item) каждого
            МФУ с zabbix_host_id в атрибут pages_total — на нём построены расход
            картриджей и рекомендации закупок.
          </Typography.Paragraph>
          <Form
            form={form}
            layout="vertical"
            onValuesChange={() => setDirty(true)}
            onFinish={onFinish}
          >
            <Form.Item name="enabled" label="Включить сбор счётчика" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              name="item_name_pattern"
              label="Имя Zabbix-item'а счётчика"
              rules={[{ required: true, message: 'Укажите имя item' }]}
            >
              <Input maxLength={128} placeholder="Page count total" />
            </Form.Item>
            <Form.Item name="interval_hours" label="Интервал, часов" rules={[{ required: true }]}>
              <InputNumber min={1} max={168} style={{ width: 160 }} />
            </Form.Item>
            <Space wrap>
              <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving} disabled={!loaded}>
                Сохранить
              </Button>
              <Button icon={<SyncOutlined spin={syncing} />} loading={syncing} onClick={syncNow}>
                Собрать сейчас
              </Button>
            </Space>
          </Form>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Интеграции: сервисные токены «список КЕ по ответственному» (шаг 6)
// ---------------------------------------------------------------------------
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

function expiryCell(expiresAt, row) {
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

function IntegrationTokensCard() {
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

export default function Settings() {
  useDocumentTitle('Настройки');
  return (
    <>
      <PageHeader
        title="Настройки"
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Администрирование' },
          { title: 'Настройки' },
        ]}
      />
      {/* P1: 8 карточек в один скролл терялись — сгруппированы по смыслу;
          antd Tabs не размонтирует посещённые панели — формы не теряются */}
      <Tabs
        defaultActiveKey="integrations"
        items={[
          {
            key: 'integrations',
            label: 'Интеграции',
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <ZabbixCard />
                  <ZabbixMappingCard />
                </Col>
                <Col xs={24} lg={12}>
                  <AdCard />
                  <CartPagesCard />
                </Col>
                <Col xs={24}>
                  <IntegrationTokensCard />
                </Col>
              </Row>
            ),
          },
          {
            key: 'docs',
            label: 'Документы и номера',
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <OrgCard />
                </Col>
                <Col xs={24} lg={12}>
                  <InventoryCard />
                </Col>
                <Col xs={24} lg={24}>
                  <QrCard />
                </Col>
              </Row>
            ),
          },
          {
            key: 'system',
            label: 'Система и справочники',
            children: (
              <>
                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <AuthCard />
                  </Col>
                  <Col xs={24} lg={12}>
                    <LifecycleCard />
                  </Col>
                </Row>
                <Row gutter={[16, 16]}>
                  <Col xs={24} lg={12}>
                    <CartLifecycleCard />
                  </Col>
                  <Col xs={24} lg={12}>
                    <CartInventoryCard />
                  </Col>
                </Row>
              </>
            ),
          },
        ]}
      />
    </>
  );
}
