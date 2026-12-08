// CartInventoryCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { NumberOutlined, SaveOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, App as AntdApp, Button, Card, Divider, Form, Input, InputNumber, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { useSettingsLoader } from './shared';

export function CartInventoryCard() {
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