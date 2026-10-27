import {
  CopyOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  EditOutlined,
  ExportOutlined,
  PlusOutlined,
  PrinterOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  AutoComplete,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import CIFormModal from '../components/CIFormModal';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import EmployeeCisSummary from '../components/EmployeeCisSummary';
import IdentityQr from '../components/IdentityQr';
import SearchSelect from '../components/SearchSelect';
import useAsyncList from '../hooks/useAsyncList';
import useTypeaheadSearch from '../hooks/useTypeaheadSearch';
import { fmtDate, fmtDateTime, fmtDateTimeSec, toISODate } from '../lib/format';
import PageHeader from '../components/PageHeader';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { cartActionLabel, cartColorMeta } from '../cartStatuses';
import { ACTION_LABELS, SEVERITY_META, STATUS_META } from '../status';
import { CI_QR_ATTR_LABELS, CI_QR_DEFAULT_FIELDS } from '../qrFields';
import { copyText } from '../utils/clipboard';

const REL_OPTIONS = [
  'uses',
  'runs_on',
  'connected_to',
  'depends_on',
  'includes',
  'hosts',
  'part_of',
];

function fmtAttr(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

// ---------------------------------------------------------------------------
// Модалка: создание связи (ТЗ 4.4 — ручное создание связей инженером)
// ---------------------------------------------------------------------------
function RelModal({ open, ci, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      form.resetFields();
      form.setFieldsValue({ direction: 'out', rel_type: 'depends_on' });
    }
  }, [open, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      if (values.direction === 'out') {
        await api(`/api/ci/${ci.id}/relationships`, {
          method: 'POST',
          body: { dst_ci_id: values.dst_ci_id, rel_type: values.rel_type },
        });
      } else {
        await api(`/api/ci/${values.dst_ci_id}/relationships`, {
          method: 'POST',
          body: { dst_ci_id: ci.id, rel_type: values.rel_type },
        });
      }
      message.success('Связь создана');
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
      title="Новая связь"
      okText="Создать"
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onClose}
      width={520}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item name="direction" label="Направление">
          <Select
            options={[
              { value: 'out', label: `Исходящая: ${ci?.name} → …` },
              { value: 'in', label: `Входящая: … → ${ci?.name}` },
            ]}
          />
        </Form.Item>
        <Form.Item
          name="dst_ci_id"
          label="Связанная КЕ"
          rules={[{ required: true, message: 'Выберите КЕ' }]}
        >
          <SearchSelect
            url="/api/ci"
            label={(r) => `${r.name} (#${r.id})`}
            valueKey="id"
            excludeValues={[ci.id]}
            placeholder="Начните вводить имя (поиск по серверу)"
            aria-label="Связанная КЕ"
          />
        </Form.Item>
        <Form.Item
          name="rel_type"
          label="Тип связи"
          rules={[{ required: true, message: 'Укажите тип связи' }]}
        >
          <AutoComplete options={REL_OPTIONS.map((v) => ({ value: v }))} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Модалка: установка ПО на КЕ (утилизация лицензий, ТЗ 4.5)
// ---------------------------------------------------------------------------
function InstallSwModal({ open, ci, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [licenses, setLicenses] = useState([]);
  const [saving, setSaving] = useState(false);
  const runLicenseSearch = useTypeaheadSearch();

  useEffect(() => {
    if (open) {
      form.resetFields();
      setLicenses([]);
    }
  }, [open, form]);

  const loadLicenses = async (swId) => {
    if (!swId) {
      setLicenses([]);
      return;
    }
    try {
      const d = await runLicenseSearch((signal) =>
        api(`/api/assets/licenses?software_id=${swId}&page_size=50`, { signal }),
      );
      if (d === undefined) return; // быстрый A→B: поздний ответ A отброшен
      setLicenses(d.items);
    } catch {
      setLicenses([]);
    }
  };

  const onValuesChange = (changed) => {
    if ('software_id' in changed) {
      form.setFieldsValue({ license_id: undefined });
      loadLicenses(changed.software_id);
    }
  };

  const onFinish = async (values) => {
    setSaving(true);
    try {
      await api(`/api/assets/ci/${ci.id}/software`, {
        method: 'POST',
        body: {
          software_id: values.software_id,
          license_id: values.license_id ?? null,
        },
      });
      message.success('ПО установлено на КЕ');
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
      title="Установить ПО на КЕ"
      okText="Установить"
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onClose}
      width={520}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        onFinish={onFinish}
        onValuesChange={onValuesChange}
      >
        <Form.Item
          name="software_id"
          label="ПО"
          rules={[{ required: true, message: 'Выберите ПО' }]}
        >
          <SearchSelect
            url="/api/assets/software"
            label={(row) => `${row.name}${row.version ? ` ${row.version}` : ''} (${row.vendor || '—'})`}
            placeholder="Выберите ПО — поиск по справочнику"
            aria-label="ПО"
          />
        </Form.Item>
        <Form.Item name="license_id" label="Лицензия (необязательно)">
          <Select
            allowClear
            options={licenses.map((l) => ({
              value: l.id,
              label: `${l.contract_number || `#${l.id}`} — ${l.purchase_qty} мест${
                l.expires_at ? `, до ${fmtDate(l.expires_at)}` : ''
              }`,
            }))}
            placeholder="Привязать конкретную лицензию"
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Модалка: перемещение КЕ на другого сотрудника (с историей)
// ---------------------------------------------------------------------------
function MoveModal({ open, ci, onClose, onSaved }) {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();
  // выбранный сотрудник — показываем, что на нём уже числится
  const toEmpId = Form.useWatch('to_employee_id', form);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    form.resetFields();
    form.setFieldsValue({ act_date: dayjs() });
    // основание по умолчанию — из реквизитов организации; guard: не писать
    // в форму после закрытия/перемонтирования модалки
    api('/api/admin/integrations/org')
      .then((org) => {
        if (!cancelled && org?.basis) form.setFieldsValue({ reason: org.basis });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, form]);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const movement = await api(`/api/ci/${ci.id}/move`, {
        method: 'POST',
        body: {
          to_employee_id: values.to_employee_id,
          comment: values.comment || null,
          act_number: values.act_number || null,
          act_date: toISODate(values.act_date) ?? null,
          reason: values.reason || null,
          condition: values.condition || null,
        },
      });
      message.success('КЕ перемещена');
      onSaved();
      onClose();
      // открываем печатную форму акта приёма-передачи по этому перемещению
      navigate(`/ci/${ci.id}/act/${movement.id}`);
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Перемещение КЕ"
      okText="Переместить"
      cancelText="Отмена"
      confirmLoading={saving}
      onOk={() => form.submit()}
      onCancel={onClose}
      width={560}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={onFinish}>
        <Form.Item label="Текущий ответственный">
          <Typography.Text>
            {ci?.employee?.full_name || ci?.managed_by || '— не назначен'}
          </Typography.Text>
        </Form.Item>
        <Form.Item
          name="to_employee_id"
          label="Новый сотрудник"
          rules={[{ required: true, message: 'Выберите сотрудника' }]}
        >
          <SearchSelect
            url="/api/employees"
            // в подсказках сразу видна загрузка: «ФИО — отдел · N КЕ»
            label={(e) =>
              `${e.full_name}${e.department ? ` — ${e.department}` : ''}${
                e.cis_count != null ? ` · ${e.cis_count} КЕ` : ''
              }`
            }
            excludeValues={ci?.employee_id ? [ci.employee_id] : undefined}
            extraParams={{ active_only: 'true', page_size: 30 }}
            placeholder="Начните вводить ФИО…"
            aria-label="Новый сотрудник"
          />
        </Form.Item>
        {toEmpId ? <EmployeeCisSummary employeeId={toEmpId} /> : null}

        <Divider plain style={{ margin: '8px 0 16px' }}>
          Акт приёма-передачи (необязательно)
        </Divider>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="act_number" label="Номер акта" style={{ flex: 1 }}>
            <Input maxLength={64} placeholder="напр. 42" />
          </Form.Item>
          <Form.Item name="act_date" label="Дата акта" style={{ flex: 1 }}>
            <DatePicker style={{ width: '100%' }} format="DD.MM.YYYY" />
          </Form.Item>
        </Space>
        <Form.Item name="reason" label="Основание">
          <Input maxLength={2000} placeholder="служебная записка, заявка…" />
        </Form.Item>
        <Form.Item name="condition" label="Состояние / комплектность">
          <Input maxLength={512} placeholder="рабочее, комплект полный" />
        </Form.Item>
        <Form.Item name="comment" label="Комментарий к перемещению">
          <Input.TextArea rows={2} maxLength={1000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Карточка КЕ
// ---------------------------------------------------------------------------
function MfpCartridgesBlock({ ciId, pagesTotal, pagesSyncedAt }) {
  // B2: картриджи этого МФУ — текущие по слотам + последние события.
  const { data, loading, error, reload } = useAsyncList(
    (signal) => api(`/api/ci/${ciId}/cartridges`, { signal }),
    [ciId],
    { initial: null },
  );
  const usage = (c) => {
    if (c.used_pages == null) return c.mfp_pages_total == null ? 'счётчик недоступен' : '';
    const res = c.resource_pages;
    const pct = res ? Math.min(Math.round((c.used_pages / res) * 100), 100) : null;
    return (
      <Space size={6}>
        <span style={{ fontSize: 12 }}>{c.used_pages.toLocaleString('ru-RU')} стр.</span>
        {pct != null && (
          <Progress percent={pct} size="small" style={{ width: 90, marginBottom: 0 }}
            status={pct >= 100 ? 'exception' : pct >= 90 ? 'warning' : 'normal'} />
        )}
      </Space>
    );
  };
  return (
    <Card id="ci-carts" title="Картриджи" loading={loading} style={{ scrollMarginTop: 8 }}>
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        data && (
          <>
            <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {pagesTotal != null
                ? `Всего напечатано страниц: ${Number(pagesTotal).toLocaleString('ru-RU')}${
                    pagesSyncedAt ? ` · обновлено ${new Date(pagesSyncedAt).toLocaleString('ru-RU')}` : ''
                  }`
                : 'Счётчик страниц не собран (интеграция Zabbix — в настройках)'}
            </Typography.Text>
            {data.current.length === 0 && (
              <Typography.Text type="secondary">Установленных картриджей нет</Typography.Text>
            )}
            {data.current.map((c) => (
              <div
                key={c.id}
                style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 }}
              >
                <Tag color={cartColorMeta(c.color).color} style={{ marginInlineEnd: 0 }}>
                  {cartColorMeta(c.color).label}
                </Tag>
                <Link to={`/cartridges?mfp=${ciId}`}>{c.name}</Link>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {c.model}
                  {c.resource_pages ? ` · ресурс ${c.resource_pages.toLocaleString('ru-RU')}` : ''}
                </Typography.Text>
                {usage(c)}
              </div>
            ))}
            {!!data.recent.length && (
              <div style={{ marginTop: 8 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  История по этому МФУ
                </Typography.Text>
                {data.recent.slice(0, 5).map((e) => (
                  <div key={e.id} style={{ fontSize: 12, color: 'var(--cmdb-text-secondary, #888)' }}>
                    {cartActionLabel(e.action)} · {new Date(e.created_at).toLocaleString('ru-RU')}
                    {e.username ? ` · ${e.username}` : ''}
                    {e.comment ? ` — ${e.comment}` : ''}
                  </div>
                ))}
              </div>
            )}
          </>
        )
      )}
    </Card>
  );
}

export default function CICard() {
  const { message } = AntdApp.useApp(); // R3-4: antd <App> вместо статических message.*
  const { id } = useParams();
  const navigate = useNavigate();
  const { canWrite, isAdmin } = useAuth();
  const [editOpen, setEditOpen] = useState(false);
  const [relOpen, setRelOpen] = useState(false);
  const [swOpen, setSwOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);

  // R1-2: abort + seq-guard (при смене ?id= или unmount старый запрос
  // отменяется; ниже — freshness-проверка, чтобы не показать карточку A под id=B).
  const ciList = useAsyncList((signal) => api(`/api/ci/${id}`, { signal }), [id], {
    initial: null,
  });
  const { reload: load, error } = ciList;
  // не показываем устаревшие данные другой КЕ при смене маршрута
  const ci = ciList.data && String(ciList.data.id) === String(id) ? ciList.data : null;
  const typesList = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  const types = typesList.data ?? [];
  // набор полей QR настраивается в «Настройки → QR-коды»; при сбое загрузки —
  // исторический дефолтный список (CI_QR_DEFAULT_FIELDS)
  const qrConfList = useAsyncList((signal) => api('/api/admin/integrations/qr', { signal }), [], {
    initial: null,
  });

  const removeCi = async () => {
    try {
      await api(`/api/ci/${id}`, { method: 'DELETE' });
      message.success('КЕ удалена');
      navigate('/ci');
    } catch (e) {
      message.error(e.message);
    }
  };

  const removeRel = async (relId) => {
    try {
      await api(`/api/ci/relationships/${relId}`, { method: 'DELETE' });
      message.success('Связь удалена');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  const removeSw = async (swId) => {
    try {
      await api(`/api/assets/ci/${id}/software/${swId}`, { method: 'DELETE' });
      message.success('ПО снято с КЕ');
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  useDocumentTitle(ci ? `КЕ: ${ci.name}` : 'Карточка КЕ');

  if (error) {
    return <ErrorState title="Не удалось загрузить карточку" error={error} onRetry={load} />;
  }
  if (!ci) return <div className="center-block"><Spin size="large" /></div>;

  const statusMeta = STATUS_META[ci.status] || { label: ci.status, color: 'default' };
  const typeDef = types.find((t) => t.id === ci.ci_type_id);
  const defs = typeDef
    ? [...typeDef.attribute_defs].sort((a, b) => a.sort_order - b.sort_order)
    : [];
  const definedKeys = new Set(defs.map((d) => d.key));
  const extraAttrs = Object.keys(ci.attributes || {}).filter((k) => !definedKeys.has(k));

  // P2-обзор: удаление отдельного атрибута из карточки. Для «лишних» ключей
  // (остались после правки конструктора, в форме недоступны) — единственный путь.
  const removeAttr = async (key) => {
    try {
      await api(`/api/ci/${ci.id}/attributes/${key}`, { method: 'DELETE' });
      message.success(`Атрибут «${key}» удалён из КЕ`);
      load();
    } catch (e) {
      message.error(e.message);
    }
  };

  // Данные для QR: набор полей берётся из настройки `qr` (карточка «QR-коды»
  // в админ-настройках). Стандартные ключи — из полей КЕ; прочие — атрибуты
  // (подпись из конструктора типа, иначе CI_QR_ATTR_LABELS, иначе сам ключ).
  // Пустые значения отбрасывает IdentityQr при сборке payload.
  const attrs = ci.attributes || {};
  const qrFields = qrConfList.data?.fields ?? CI_QR_DEFAULT_FIELDS;
  const stdQr = {
    id: { label: 'ID КЕ', value: ci.id },
    name: { label: 'Имя', value: ci.name },
    type: { label: 'Тип КЕ', value: ci.ci_type?.name },
    status: { label: 'Статус', value: statusMeta.label },
    description: { label: 'Описание', value: ci.description },
    managed_by: { label: 'Ответственный', value: ci.managed_by },
    inv: {
      label: 'Инвентарный номер',
      // инв. номера отдельным полем нет: inv (исторические inv_no/inventory_no
      // — fallback), иначе — ID КЕ (как исторически)
      value: attrs.inv ?? attrs.inv_no ?? attrs.inventory_no ?? ci.id,
    },
  };
  const qrItems = qrFields.map((k) =>
    k in stdQr
      ? stdQr[k]
      : {
          label:
            defs.find((d) => d.key === k)?.label || CI_QR_ATTR_LABELS[k] || k,
          value: attrs[k],
        },
  );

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
    {
      title: '',
      key: 'actions',
      width: 60,
      render: (_, row) =>
        canWrite && (
          <Popconfirm title="Удалить связь?" onConfirm={() => removeRel(row.id)}>
            <Button size="small" danger icon={<DisconnectOutlined />} />
          </Popconfirm>
        ),
    },
  ];

  const swColumns = [
    { title: 'ПО', dataIndex: 'name' },
    { title: 'Производитель', dataIndex: 'vendor', width: 160, render: (v) => v || '—' },
    { title: 'Версия', dataIndex: 'version', width: 110, render: (v) => v || '—' },
    {
      title: 'Лицензия',
      width: 200,
      render: (_, row) => {
        if (!row.license_expires_at) return row.license_id ? <Tag>бессрочная</Tag> : '—';
        const days = dayjs(row.license_expires_at).diff(dayjs(), 'day');
        const color = days <= 0 ? 'red' : days <= 30 ? 'orange' : 'green';
        return (
          <Tag color={color}>
            до {fmtDate(row.license_expires_at)}
            {days <= 30 && days > 0 ? ` (${days} дн.)` : days <= 0 ? ' (истекла)' : ''}
          </Tag>
        );
      },
    },
    {
      title: '',
      key: 'actions',
      width: 70,
      render: (_, row) =>
        canWrite && (
          <Popconfirm title="Снять ПО с КЕ?" onConfirm={() => removeSw(row.software_id)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        ),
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
      render: (v) => fmtDateTime(v),
    },
    {
      title: 'Состояние',
      width: 150,
      render: (_, row) =>
        row.state === 'ok' ? (
          <Tag color="green">
            Разрешена{row.resolved_at ? ` ${fmtDate(row.resolved_at)}` : ''}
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
      render: (v) => fmtDateTimeSec(v),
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

  const movementColumns = [
    {
      title: 'Время',
      dataIndex: 'created_at',
      width: 160,
      render: (v) => fmtDateTimeSec(v),
    },
    { title: 'От кого', dataIndex: 'from_name', render: (v) => v || '— (не назначен)' },
    { title: 'Кому', dataIndex: 'to_name', render: (v) => v || '—' },
    { title: 'Кто выполнил', dataIndex: 'moved_by', width: 140, render: (v) => v || '—' },
    { title: 'Комментарий', dataIndex: 'comment', render: (v) => v || '—' },
    {
      title: 'Акт',
      key: 'act',
      width: 90,
      render: (_, row) => (
        <Button
          size="small"
          icon={<PrinterOutlined />}
          onClick={() => navigate(`/ci/${ci.id}/act/${row.id}`)}
        >
          Акт
        </Button>
      ),
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <PageHeader
        title={ci.name}
        breadcrumbs={[
          { title: 'Главная', to: '/' },
          { title: 'Реестр КЕ', to: '/ci' },
          { title: ci.name },
        ]}
        extra={
          <>
            <Tag color={statusMeta.color}>{statusMeta.label}</Tag>
            <Tag>{ci.ci_type.name}</Tag>
            {canWrite && (
              <Button icon={<EditOutlined />} onClick={() => setEditOpen(true)}>
                Редактировать
              </Button>
            )}
            {isAdmin && (
              <Popconfirm title="Удалить КЕ?" onConfirm={removeCi}>
                <Button danger icon={<DeleteOutlined />}>
                  Удалить
                </Button>
              </Popconfirm>
            )}
          </>
        }
      />

      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Button
            size="small"
            icon={<CopyOutlined />}
            title="Скопировать имя в буфер обмена"
            onClick={() =>
              copyText(ci.name)
                .then(() => message.success('Имя скопировано'))
                .catch(() => message.error('Не удалось скопировать'))
            }
          >
            Скопировать имя
          </Button>
          <Button
            size="small"
            icon={<CopyOutlined />}
            title="Скопировать ID в буфер обмена"
            onClick={() =>
              copyText(String(ci.id))
                .then(() => message.success('ID скопирован'))
                .catch(() => message.error('Не удалось скопировать'))
            }
          >
            Скопировать ID
          </Button>
          {canWrite && (
            <Button
              size="small"
              icon={<SwapOutlined />}
              onClick={() => setMoveOpen(true)}
              title="Переместить КЕ на другого сотрудника"
            >
              Перемещение
            </Button>
          )}
          {ci.zabbix_web_url && (
            <Button
              size="small"
              icon={<ExportOutlined />}
              href={ci.zabbix_web_url}
              target="_blank"
              rel="noopener noreferrer"
              title="Открыть узел в веб-интерфейсе Zabbix"
            >
              В Zabbix
            </Button>
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Узел Zabbix: {ci.zabbix_host_id || 'не сопоставлен'}
          </Typography.Text>
        </Space>
      </Card>

      {/* P2: быстрая навигация по секциям длинной карточки (browser-jump по id) */}
      <Space wrap size={8} style={{ marginTop: -8 }}>
        {[
          ['#ci-main', 'Основное'],
          ['#ci-attrs', 'Атрибуты'],
          ...(ci.ci_type?.code === 'mfu' ? [['#ci-carts', 'Картриджи']] : []),
          ['#ci-rels', 'Зависимости'],
          ['#ci-sw', 'ПО'],
          ['#ci-alarms', 'Аварии'],
          ['#ci-history', 'История'],
          ['#ci-moves', 'Перемещения'],
        ].map(([href, label]) => (
          <Typography.Link key={href} href={href} style={{ fontSize: 13 }}>
            {label}
          </Typography.Link>
        ))}
      </Space>

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card id="ci-main" title="Основная информация" style={{ scrollMarginTop: 8 }}>
            <Descriptions column={1} size="small">
              <Descriptions.Item label="ID">{ci.id}</Descriptions.Item>
              <Descriptions.Item label="Описание">{ci.description || '—'}</Descriptions.Item>
              <Descriptions.Item label="Ответственный">
                {ci.employee ? (
                  <Link to={`/employees?q=${encodeURIComponent(ci.employee.full_name)}`}>
                    {ci.employee.full_name}
                  </Link>
                ) : (
                  ci.managed_by || '—'
                )}
              </Descriptions.Item>
              <Descriptions.Item label="Zabbix host ID">{ci.zabbix_host_id || '—'}</Descriptions.Item>
              <Descriptions.Item label="Создано">
                {fmtDateTime(ci.created_at)}
              </Descriptions.Item>
              <Descriptions.Item label="Обновлено">
                {fmtDateTime(ci.updated_at)}
              </Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card title="QR-код">
            <IdentityQr items={qrItems} file={`ci-${ci.id}.svg`} />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card id="ci-attrs" title="Атрибуты" style={{ scrollMarginTop: 8 }}>
            <Descriptions column={1} size="small">
              {defs.map((d) => (
                <Descriptions.Item key={d.key} label={d.label}>
                  <Space size={4}>
                    {fmtAttr(ci.attributes?.[d.key])}
                    {canWrite && Object.hasOwn(attrs, d.key) && (
                      <Popconfirm
                        title={`Удалить атрибут «${d.label}» из КЕ?`}
                        okText="Удалить"
                        onConfirm={() => removeAttr(d.key)}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={`Удалить атрибут ${d.key}`}
                        />
                      </Popconfirm>
                    )}
                  </Space>
                </Descriptions.Item>
              ))}
              {extraAttrs.map((k) => (
                <Descriptions.Item key={k} label={k}>
                  <Space size={4}>
                    {fmtAttr(ci.attributes[k])}
                    {canWrite && (
                      <Popconfirm
                        title={`Удалить лишний ключ «${k}»? Он недоступен в форме редактирования.`}
                        okText="Удалить"
                        onConfirm={() => removeAttr(k)}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={`Удалить атрибут ${k}`}
                        />
                      </Popconfirm>
                    )}
                  </Space>
                </Descriptions.Item>
              ))}
              {defs.length === 0 && extraAttrs.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Атрибуты не заданы" />
              )}
            </Descriptions>
          </Card>
        </Col>

        {ci.ci_type?.code === 'mfu' && (
          <Col xs={24}>
            <MfpCartridgesBlock ciId={ci.id} pagesTotal={ci.attributes?.pages_total} pagesSyncedAt={ci.attributes?.pages_synced_at} />
          </Col>
        )}

        <Col xs={24} md={12}>
          <Card id="ci-rels" style={{ scrollMarginTop: 8 }}
            title={`Зависимости (${ci.relationships.length})`}
            extra={
              canWrite && (
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => setRelOpen(true)}
                >
                  Связь
                </Button>
              )
            }
          >
            <DataTable
              size="small"
              rowKey="id"
              columns={relColumns}
              dataSource={ci.relationships}
              pagination={false}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Связей нет" />}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card id="ci-sw" style={{ scrollMarginTop: 8 }}
            title={`Программное обеспечение (${ci.software.length})`}
            extra={
              canWrite && (
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => setSwOpen(true)}
                >
                  Установить ПО
                </Button>
              )
            }
          >
            <DataTable
              size="small"
              rowKey="software_id"
              columns={swColumns}
              dataSource={ci.software}
              pagination={false}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="ПО не установлено" />}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card id="ci-alarms" style={{ scrollMarginTop: 8 }} title={`Аварии Zabbix (${ci.alarms.length})`}>
            <DataTable
              size="small"
              rowKey="id"
              columns={alarmColumns}
              dataSource={ci.alarms}
              pagination={{ pageSize: 10 }}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Аварий нет" />}
            />
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card id="ci-history" style={{ scrollMarginTop: 8 }} title={`История изменений (${ci.history.length})`}>
            <DataTable
              size="small"
              rowKey="id"
              columns={historyColumns}
              dataSource={ci.history}
              pagination={{ pageSize: 10 }}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="История изменений пока пуста" />}
            />
          </Card>
        </Col>

        <Col xs={24}>
          <Card id="ci-moves" style={{ scrollMarginTop: 8 }} title={`Перемещения (${(ci.movements || []).length})`}>
            <DataTable
              size="small"
              rowKey="id"
              columns={movementColumns}
              dataSource={ci.movements || []}
              pagination={{ pageSize: 10 }}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Перемещений пока не было" />}
            />
          </Card>
        </Col>
      </Row>

      <CIFormModal
        open={editOpen}
        ci={ci}
        types={types}
        onClose={() => setEditOpen(false)}
        onSaved={load}
      />
      <RelModal open={relOpen} ci={ci} onClose={() => setRelOpen(false)} onSaved={load} />
      <InstallSwModal open={swOpen} ci={ci} onClose={() => setSwOpen(false)} onSaved={load} />
      <MoveModal open={moveOpen} ci={ci} onClose={() => setMoveOpen(false)} onSaved={load} />
    </Space>
  );
}
