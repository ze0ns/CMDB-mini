import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Typography,
  message,
} from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import ErrorState from '../../components/ErrorState';
import PageHeader from '../../components/PageHeader';
import useDocumentTitle from '../../hooks/useDocumentTitle';

// ---------------------------------------------------------------------------
// Загрузка одной карточки настроек (R0-3, D3): GET с повтором и запрет PUT,
// пока значения не загружены — иначе сбой GET + «Сохранить» затирал бы
// реальную конфигурацию пустой формой.
// ---------------------------------------------------------------------------
function useSettingsLoader(url, form) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api(url)
      .then((d) => {
        if (cancelled) return;
        form.setFieldsValue(d);
        setLoaded(true);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [url, form, nonce]);

  return { loading, error, loaded, retry: () => setNonce((n) => n + 1) };
}

// ---------------------------------------------------------------------------
// Настройки Zabbix (ТЗ 4.3)
// ---------------------------------------------------------------------------
function ZabbixCard() {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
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
          rules={[{ required: true, message: 'Укажите URL' }]}
          extra="Только HTTPS. http:// вызывают редирект 301 и ошибку 412."
        >
          <Input placeholder="https://zabbix.example.local/api_jsonrpc.php" />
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
        <Form.Item name="default_type_code" label="Тип КЕ по умолчанию для импорта">
          <Input placeholder="server" />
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
  const { isAdmin } = useAuth();
  const [rules, setRules] = useState([]);
  const [assets, setAssets] = useState([]);
  const [pattern, setPattern] = useState('');
  const [assetId, setAssetId] = useState(undefined);
  const [comment, setComment] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const [m, a] = await Promise.all([
        api('/api/admin/integrations/zabbix/mappings'),
        api('/api/it-assets?page_size=200'),
      ]);
      setRules(m);
      setAssets(a.items || []);
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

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
          <Button size="small" danger icon={<DeleteOutlined />} />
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
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="ИТ-Актив"
            style={{ flex: 3 }}
            value={assetId}
            onChange={setAssetId}
            options={assets.map((a) => ({ value: a.id, label: `#${a.id} ${a.name}` }))}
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
        <Table
          size="small"
          rowKey="id"
          dataSource={rules}
          pagination={false}
          columns={columns}
          locale={{ emptyText: 'Правила не заданы' }}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Настройки Active Directory (ТЗ 4.4)
// ---------------------------------------------------------------------------
function AdCard() {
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
        </Col>
      </Row>
    </>
  );
}
