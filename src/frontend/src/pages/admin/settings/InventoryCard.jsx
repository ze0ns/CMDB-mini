// InventoryCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { NumberOutlined, SaveOutlined } from '@ant-design/icons';
import { Alert, App as AntdApp, Button, Card, Divider, Form, Input, InputNumber, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { useSettingsLoader } from './shared';

export function InventoryCard() {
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