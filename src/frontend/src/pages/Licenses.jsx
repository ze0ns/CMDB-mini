import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import {
  App as AntdApp,
  Alert,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import SearchSelect from '../components/SearchSelect';
import useDirtyClose from '../hooks/useDirtyClose';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';
import { fmtDate, toISODate } from '../lib/format';
import { LICENSE_TYPE_LABELS, SW_TYPE_LABELS } from '../status';

const TYPE_TAG = { system: 'purple', application: 'blue' };

// ---------------------------------------------------------------------------
// Модалка лицензии
// ---------------------------------------------------------------------------
function LicenseModal({ open, lic, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4: закрытие заполненной формы — с подтверждением
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (lic) {
      form.setFieldsValue({
        ...lic,
        purchased_at: lic.purchased_at ? dayjs(lic.purchased_at) : null,
        expires_at: lic.expires_at ? dayjs(lic.expires_at) : null,
      });
    } else {
      form.setFieldsValue({ license_type: 'personal', purchase_qty: 1 });
    }
  }, [open, lic, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const payload = {
        ...values,
        // R2-7: даты лицензии — КАЛЕНДАРНАЯ дата (transport ISO 'YYYY-MM-DD').
        // Сервер сравнивает окно «истекающих» по бизнес-дате (biztime), поэтому
        // «сегодня» на фронте и на сервере совпадает при любом TZ процесса.
        purchased_at: toISODate(values.purchased_at) ?? null,
        expires_at: toISODate(values.expires_at) ?? null,
      };
      if (lic) {
        // R0-1 (D1): не-администратор получает ключ замаскированным ("***") —
        // отправлять маску назад нельзя (сервер не должен затирать реальный ключ)
        if (payload.license_key === '***') delete payload.license_key;
        await api(`/api/assets/licenses/${lic.id}`, { method: 'PATCH', body: payload });
        message.success('Лицензия обновлена');
      } else {
        await api('/api/assets/licenses', { method: 'POST', body: payload });
        message.success('Лицензия добавлена');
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
      title={lic ? `Лицензия #${lic.id}` : 'Новая лицензия'}
      okText={lic ? 'Сохранить' : 'Добавить'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="software_id"
          label="ПО"
          rules={[{ required: true, message: 'Выберите ПО' }]}
        >
          <SearchSelect
            url="/api/assets/software"
            label={(row) => `${row.name}${row.version ? ` ${row.version}` : ''}`}
            pinned={
              lic?.software_id
                ? [{ value: lic.software_id, label: lic.software_name || `#${lic.software_id}` }]
                : undefined
            }
            placeholder="ПО — поиск по справочнику"
            aria-label="ПО"
          />
        </Form.Item>
        <Form.Item name="contract_number" label="Номер договора">
          <Input maxLength={128} />
        </Form.Item>
        <Form.Item
          name="license_key"
          label="Лицензионный ключ (*** — не изменять, если не меняется)"
        >
          <Input.TextArea rows={2} />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="license_type" label="Тип лицензии" style={{ flex: 1 }}>
            <Select
              options={Object.entries(LICENSE_TYPE_LABELS).map(([value, label]) => ({
                value,
                label,
              }))}
            />
          </Form.Item>
          <Form.Item
            name="purchase_qty"
            label="Куплено мест"
            style={{ flex: 1 }}
            rules={[{ required: true, message: 'Укажите число мест' }]}
          >
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="purchased_at" label="Дата покупки" style={{ flex: 1 }}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="expires_at" label="Дата окончания" style={{ flex: 1 }}>
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
        </Space>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Модалка ПО
// ---------------------------------------------------------------------------
function SoftwareModal({ open, sw, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4: закрытие заполненной формы — с подтверждением
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (sw) form.setFieldsValue(sw);
    else form.setFieldsValue({ sw_type: 'application' });
  }, [open, sw, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      if (sw) {
        await api(`/api/assets/software/${sw.id}`, { method: 'PATCH', body: values });
        message.success('ПО обновлено');
      } else {
        await api('/api/assets/software', { method: 'POST', body: values });
        message.success('ПО добавлено');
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
      title={sw ? `ПО: ${sw.name}` : 'Новое ПО'}
      okText={sw ? 'Сохранить' : 'Добавить'}
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={() => requestClose(onClose)}
      width={480}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item
          name="name"
          label="Название"
          rules={[{ required: true, message: 'Введите название' }]}
        >
          <Input maxLength={256} />
        </Form.Item>
        <Form.Item name="vendor" label="Производитель">
          <Input maxLength={128} />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="sw_type" label="Тип" style={{ flex: 1 }}>
            <Select
              options={Object.entries(SW_TYPE_LABELS).map(([value, label]) => ({
                value,
                label,
              }))}
            />
          </Form.Item>
          <Form.Item name="version" label="Версия" style={{ flex: 1 }}>
            <Input maxLength={64} />
          </Form.Item>
        </Space>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Страница «Лицензии и ПО» (ТЗ 4.5 / 6.5)
// ---------------------------------------------------------------------------
export default function Licenses() {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const { canWrite, isAdmin } = useAuth();
  const [query, setQuery] = useQueryState({
    tab: 'licenses',
    page: 1,
    page_size: 20,
    onlyExpiring: undefined,
    software_id: undefined,
    sw_page: 1,
  });
  const { tab, page, page_size: pageSize } = query;
  const onlyExpiring = query.onlyExpiring === '1';
  // R0-5 (D5): фильтр по ПО — серверный (software_id), а не по строкам
  // текущей страницы (клиентский onFilter фильтровал только видимые 20 строк)
  const softwareId = query.software_id || '';

  const [licModal, setLicModal] = useState({ open: false, lic: null });
  const [swModal, setSwModal] = useState({ open: false, sw: null });

  useDocumentTitle('Лицензии и ПО');

  // R1-2: загрузчики на useAsyncList. R2-2: вкладки/пикеры «ПО» пагинируются
  // серверно — выгрузка page_size=500 в справочник ПО удалена.
  const swPage = query.sw_page;
  const softwareTab = useAsyncList(
    (signal) =>
      tab === 'software'
        ? api(
            `/api/assets/software?${new URLSearchParams({ page: String(swPage), page_size: '20' })}`,
            { signal },
          )
        : Promise.resolve({ items: [], total: 0 }),
    [tab, swPage],
    { initial: { items: [], total: 0 } },
  );
  const software = softwareTab.data?.items ?? [];
  const swTotal = softwareTab.data?.total ?? 0;
  const loadSoftware = softwareTab.reload;

  const licensesList = useAsyncList(
    (signal) => {
      const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
      if (onlyExpiring) params.set('expiring_days', '30');
      if (softwareId) params.set('software_id', softwareId);
      return api(`/api/assets/licenses?${params}`, { signal });
    },
    [page, pageSize, onlyExpiring, softwareId],
    { initial: { items: [], total: 0 } },
  );
  const licenses = licensesList.data?.items ?? [];
  const licTotal = licensesList.data?.total ?? 0;
  const loading = licensesList.loading;
  const error = licensesList.error;
  const loadLicenses = licensesList.reload;

  const alertsList = useAsyncList(
    (signal) => api('/api/assets/licenses/alerts', { signal }),
    [],
    { initial: null },
  );
  const alerts = alertsList.data;
  const loadAlerts = alertsList.reload;

  const removeLicense = async (id) => {
    try {
      await api(`/api/assets/licenses/${id}`, { method: 'DELETE' });
      message.success('Лицензия удалена');
      loadLicenses();
      loadAlerts();
    } catch (e) {
      message.error(e.message);
    }
  };

  const removeSoftware = async (id) => {
    try {
      await api(`/api/assets/software/${id}`, { method: 'DELETE' });
      message.success('ПО удалено');
      loadSoftware();
      loadLicenses();
      loadAlerts();
    } catch (e) {
      message.error(e.message);
    }
  };

  const licColumns = [
    {
      title: 'ПО',
      dataIndex: 'software_name',
      render: (v, r) => v || `#${r.software_id}`,
    },
    {
      title: 'Договор',
      dataIndex: 'contract_number',
      render: (v) => v || '—',
    },
    {
      title: 'Тип',
      dataIndex: 'license_type',
      width: 120,
      render: (v) => <Tag>{LICENSE_TYPE_LABELS[v] || v}</Tag>,
    },
    {
      title: 'Куплено',
      dataIndex: 'purchase_qty',
      width: 95,
      align: 'right',
    },
    {
      title: 'Назначено*',
      dataIndex: 'assigned',
      width: 110,
      align: 'right',
    },
    {
      title: 'Доступно*',
      dataIndex: 'available',
      width: 110,
      align: 'right',
      render: (v) => (
        <Tooltip title="Доступно = куплено (по ПО) − назначено">
          <Tag color={v <= 0 ? 'red' : 'green'}>{v}</Tag>
        </Tooltip>
      ),
    },
    {
      title: 'Истекает',
      dataIndex: 'expires_at',
      width: 160,
      render: (v) => {
        if (!v) return <Tag>бессрочно</Tag>;
        // R2-7: цельные календарные дни (полночь→полночь), как на сервере
        const days = dayjs(v).startOf('day').diff(dayjs().startOf('day'), 'day');
        const color = days <= 0 ? 'red' : days <= 30 ? 'orange' : 'green';
        return (
          <Tag color={color}>
            {fmtDate(v)}
            {days <= 30 ? ` (${days > 0 ? days : 'истекла'}${days > 0 ? ' дн.' : ''})` : ''}
          </Tag>
        );
      },
    },
    {
      title: '',
      key: 'actions',
      width: 90,
      render: (_, row) => (
        <Space size={4}>
          {canWrite && (
            <Button
              size="small"
              icon={<EditOutlined />}
              aria-label="Изменить лицензию"
              title="Изменить"
              onClick={() => setLicModal({ open: true, lic: row })}
            />
          )}
          {isAdmin && (
            <Popconfirm
              title="Удалить лицензию?"
              onConfirm={() => removeLicense(row.id)}
            >
              <Button size="small" danger icon={<DeleteOutlined />} aria-label="Удалить лицензию" title="Удалить" />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const swColumns = [
    { title: 'Название', dataIndex: 'name' },
    { title: 'Производитель', dataIndex: 'vendor', render: (v) => v || '—' },
    {
      title: 'Тип',
      dataIndex: 'sw_type',
      width: 130,
      render: (v) => <Tag color={TYPE_TAG[v]}>{SW_TYPE_LABELS[v] || v}</Tag>,
    },
    { title: 'Версия', dataIndex: 'version', width: 110, render: (v) => v || '—' },
    {
      title: '',
      key: 'actions',
      width: 90,
      render: (_, row) => (
        <Space size={4}>
          {canWrite && (
            <Button
              size="small"
              icon={<EditOutlined />}
              aria-label="Изменить ПО"
              title="Изменить"
              onClick={() => setSwModal({ open: true, sw: row })}
            />
          )}
          {isAdmin && (
            <Popconfirm title="Удалить ПО?" onConfirm={() => removeSoftware(row.id)}>
              <Button size="small" danger icon={<DeleteOutlined />} aria-label="Удалить ПО" title="Удалить" />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Лицензии и ПО"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Лицензии и ПО' }]}
      />
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      {error && <ErrorState error={error} onRetry={loadLicenses} />}
      {alerts && (alerts.deficit.length > 0 || alerts.expiring.length > 0) && (
        <Card size="small" title={`Проблемы с лицензиями (горизонт ${alerts.warning_days} дн.)`}>
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            {alerts.deficit.map((d) => (
              <Alert
                key={`d${d.software_id}`}
                type="error"
                showIcon
                message={`Дефицит: ${d.software} — нехватка ${d.shortage} мест (куплено ${d.purchased}, назначено ${d.assigned})`}
              />
            ))}
            {alerts.expiring.map((e) => (
              <Alert
                key={`e${e.license_id}`}
                type="warning"
                showIcon
                message={`Истекает: ${e.software} — ${fmtDate(e.expires_at)} (осталось ${e.days_left} дн.)`}
              />
            ))}
          </Space>
        </Card>
      )}

      <Tabs
        activeKey={tab}
        onChange={(k) => setQuery({ tab: k })}
        items={[
          {
            key: 'licenses',
            label: `Лицензии (${licTotal})`,
            children: (
              <Card
                size="small"
                extra={
                  <Space>
                    {canWrite && (
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        onClick={() => setLicModal({ open: true, lic: null })}
                      >
                        Добавить лицензию
                      </Button>
                    )}
                  </Space>
                }
              >
                <DataTable
                  size="small"
                  rowKey="id"
                  loading={loading}
                  columns={licColumns}
                  dataSource={licenses}
                  scroll={{ x: 900 }}
                  footer={() => (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      * назначено и доступно считаются по всем лицензиям выбранного ПО
                    </Typography.Text>
                  )}
                  pagination={{
                    current: page,
                    pageSize,
                    total: licTotal,
                    showSizeChanger: true,
                    showTotal: (t) => `Всего: ${t}`,
                    onChange: (p, ps) => setQuery({ page: p, page_size: ps }),
                  }}
                />
                <Space style={{ marginTop: 8 }} wrap>
                  <Button
                    size="small"
                    type={onlyExpiring ? 'primary' : 'default'}
                    onClick={() =>
                      setQuery({ onlyExpiring: onlyExpiring ? undefined : '1', page: 1 })
                    }
                  >
                    Только истекающие ≤ 30 дн.
                  </Button>
                  <SearchSelect
                    url="/api/assets/software"
                    label={(row) => row.name}
                    placeholder="Фильтр по ПО — поиск по справочнику"
                    aria-label="Фильтр по ПО"
                    style={{ width: 260 }}
                    value={softwareId ? Number(softwareId) : undefined}
                    onChange={(v) => setQuery({ software_id: v ?? undefined, page: 1 })}
                  />
                </Space>
              </Card>
            ),
          },
          {
            key: 'software',
            label: `Программное обеспечение (${swTotal})`,
            children: (
              <Card
                size="small"
                extra={
                  canWrite && (
                    <Button
                      type="primary"
                      icon={<PlusOutlined />}
                      onClick={() => setSwModal({ open: true, sw: null })}
                    >
                      Добавить ПО
                    </Button>
                  )
                }
              >
                <DataTable
                  size="small"
                  rowKey="id"
                  columns={swColumns}
                  dataSource={software}
                  loading={softwareTab.loading}
                  onChange={(pag) => setQuery({ sw_page: pag.current })}
                  pagination={{ current: swPage, pageSize: 20, total: swTotal }}
                />
              </Card>
            ),
          },
        ]}
      />

      <LicenseModal
        open={licModal.open}
        lic={licModal.lic}
        onClose={() => setLicModal({ open: false, lic: null })}
        onSaved={() => {
          loadLicenses();
          loadAlerts();
        }}
      />
      <SoftwareModal
        open={swModal.open}
        sw={swModal.sw}
        onClose={() => setSwModal({ open: false, sw: null })}
        onSaved={() => {
          loadSoftware();
          loadLicenses(); // имя ПО попало и в колонку лицензий (software_name)
        }}
      />
      </Space>
    </>
  );
}
