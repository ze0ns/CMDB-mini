import { DeleteOutlined, NumberOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import DataTable from '../../components/DataTable';
import SearchSelect from '../../components/SearchSelect';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useAsyncList from '../../hooks/useAsyncList';
import useDocumentTitle from '../../hooks/useDocumentTitle';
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
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Zabbix" loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
      <Form form={form} layout="vertical" onFinish={onFinish}>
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
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Active Directory (LDAP)" loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
      <Form form={form} layout="vertical" onFinish={onFinish}>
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
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const authMode = Form.useWatch('auth_mode', form);

  return (
    <Card title="Аутентификация" loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
      <Form form={form} layout="vertical" onFinish={onFinish}>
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
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Организация (для актов)" loading={loading}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
      <Form form={form} layout="vertical" onFinish={onFinish}>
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
  const [genCount, setGenCount] = useState(50);
  const [genType, setGenType] = useState(undefined);
  const [genName, setGenName] = useState('');

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api('/api/admin/integrations/inventory', {
        method: 'PUT',
        body: { template: values.template },
      });
      message.success('Шаблон инвентарных номеров сохранён');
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

  return (
    <Card title="Инвентарные номера" loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <>
          <Form form={form} layout="vertical" onFinish={onFinish}>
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
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// QR-коды: какие поля КЕ кодируются в идентификационный QR (настройка `qr`)
// ---------------------------------------------------------------------------
function QrCard() {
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
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="QR-коды" loading={loading} style={{ marginTop: 16 }}>
      {error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : (
        <Form form={form} layout="vertical" onFinish={onFinish}>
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
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <ZabbixCard />
          <ZabbixMappingCard />
        </Col>
        <Col xs={24} lg={12}>
          <AuthCard />
          <OrgCard />
        </Col>
        <Col xs={24} lg={12}>
          <AdCard />
          <InventoryCard />
          <QrCard />
        </Col>
      </Row>
    </>
  );
}
