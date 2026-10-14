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
  Row,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd';
import dayjs from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import CIFormModal from '../components/CIFormModal';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import IdentityQr from '../components/IdentityQr';
import useAsyncList from '../hooks/useAsyncList';
import useTypeaheadSearch from '../hooks/useTypeaheadSearch';
import { fmtDate, fmtDateTime, fmtDateTimeSec, toISODate } from '../lib/format';
import PageHeader from '../components/PageHeader';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { ACTION_LABELS, SEVERITY_META, STATUS_META } from '../status';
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
  const [form] = Form.useForm();
  const [options, setOptions] = useState([]);
  const [saving, setSaving] = useState(false);
  // R1-2: поиск КЕ — с abort и guard'ом устаревания ответа
  const runSearch = useTypeaheadSearch();

  useEffect(() => {
    if (open) {
      form.resetFields();
      setOptions([]);
      form.setFieldsValue({ direction: 'out', rel_type: 'depends_on' });
    }
  }, [open, form]);

  const searchCi = async (q) => {
    if (!q || q.length < 1) {
      setOptions([]);
      return;
    }
    try {
      const d = await runSearch((signal) =>
        api(`/api/ci?q=${encodeURIComponent(q)}&page_size=20`, { signal }),
      );
      if (d === undefined) return; // ответ устарел — более новый поиск в полёте
      setOptions(
        d.items
          .filter((i) => i.id !== ci.id)
          .map((i) => ({ value: i.id, label: `${i.name} (#${i.id})` })),
      );
    } catch {
      setOptions([]);
    }
  };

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
          <Select
            showSearch
            filterOption={false}
            onSearch={searchCi}
            options={options}
            placeholder="Начните вводить имя…"
            notFoundContent="Введите имя для поиска"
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
  const [form] = Form.useForm();
  const [licenses, setLicenses] = useState([]);
  const [saving, setSaving] = useState(false);
  const runLicenseSearch = useTypeaheadSearch();

  // R1-2: список ПО грузится через useAsyncList только при открытом окне.
  const swList = useAsyncList(
    (signal) =>
      open
        ? api('/api/assets/software?page_size=500', { signal })
        : Promise.resolve({ items: [] }),
    [open],
    { initial: { items: [] } },
  );
  const software = swList.data?.items ?? [];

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
        api(`/api/assets/licenses?software_id=${swId}&page_size=100`, { signal }),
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
          <Select
            showSearch
            optionFilterProp="label"
            options={software.map((s) => ({ value: s.id, label: s.name }))}
            placeholder="Выберите ПО из справочника"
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
  const [form] = Form.useForm();
  const [options, setOptions] = useState([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();
  // R1-2: abort + guard устаревших ответов для typeahead и для загрузки реквизитов
  const runEmployeeSearch = useTypeaheadSearch();

  const searchEmployees = useCallback(
    async (query) => {
      setSearching(true);
      try {
        const params = new URLSearchParams({ page_size: '50', active_only: 'true' });
        if (query) params.set('q', query);
        const d = await runEmployeeSearch((signal) =>
          api(`/api/employees?${params}`, { signal }),
        );
        if (d === undefined) return; // более новый поиск уже в полёте
        setOptions(
          d.items
            .filter((e) => e.id !== ci?.employee_id)
            .map((e) => ({
              value: e.id,
              label: e.department ? `${e.full_name} — ${e.department}` : e.full_name,
            })),
        );
      } catch {
        setOptions([]);
      } finally {
        setSearching(false);
      }
    },
    [ci?.employee_id, runEmployeeSearch],
  );

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    form.resetFields();
    form.setFieldsValue({ act_date: dayjs() });
    searchEmployees('');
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
  }, [open, form, searchEmployees]);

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
          <Select
            showSearch
            filterOption={false}
            onSearch={searchEmployees}
            loading={searching}
            options={options}
            placeholder="Начните вводить ФИО…"
            notFoundContent={searching ? 'Поиск…' : 'Ничего не найдено'}
          />
        </Form.Item>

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
export default function CICard() {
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

  // Данные для QR: у КЕ нет отдельного поля «инвентарный номер», поэтому берём
  // подходящий атрибут (если задан), иначе — ID КЕ; серийный номер — атрибут serial.
  const attrs = ci.attributes || {};
  const invNo = attrs.inventory_no ?? attrs.inv_no ?? ci.id;
  const qrItems = [
    { label: 'Инвентарный номер', value: invNo },
    { label: 'Имя', value: ci.name },
    { label: 'Описание', value: ci.description },
    { label: 'Ответственный', value: ci.managed_by },
    { label: 'Серийный номер', value: attrs.serial },
  ];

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

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card title="Основная информация">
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
          <Card title="Атрибуты">
            <Descriptions column={1} size="small">
              {defs.map((d) => (
                <Descriptions.Item key={d.key} label={d.label}>
                  {fmtAttr(ci.attributes?.[d.key])}
                </Descriptions.Item>
              ))}
              {extraAttrs.map((k) => (
                <Descriptions.Item key={k} label={k}>
                  {fmtAttr(ci.attributes[k])}
                </Descriptions.Item>
              ))}
              {defs.length === 0 && extraAttrs.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Атрибуты не заданы" />
              )}
            </Descriptions>
          </Card>
        </Col>

        <Col xs={24} md={12}>
          <Card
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
          <Card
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
          <Card title={`Аварии Zabbix (${ci.alarms.length})`}>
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
          <Card title={`История изменений (${ci.history.length})`}>
            <DataTable
              size="small"
              rowKey="id"
              columns={historyColumns}
              dataSource={ci.history}
              pagination={{ pageSize: 10 }}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Нет записей" />}
            />
          </Card>
        </Col>

        <Col xs={24}>
          <Card title={`Перемещения (${(ci.movements || []).length})`}>
            <DataTable
              size="small"
              rowKey="id"
              columns={movementColumns}
              dataSource={ci.movements || []}
              pagination={{ pageSize: 10 }}
              emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Перемещений нет" />}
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
