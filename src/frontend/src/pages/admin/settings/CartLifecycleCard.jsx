// CartLifecycleCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { SaveOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Space, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../api';
import useLeaveGuard from '../../../hooks/useLeaveGuard';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';
import { bootstrapLifecycle } from '../../../lifecycle';
import { LifecycleSection } from './shared';

export function CartLifecycleCard() {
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