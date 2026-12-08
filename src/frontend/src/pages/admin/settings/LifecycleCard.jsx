// LifecycleCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined, UndoOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Space, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { bootstrapLifecycle } from '../../../lifecycle';
import { LifecycleSection } from './shared';

export function LifecycleCard() {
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