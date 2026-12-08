// shared: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import { Button, ColorPicker, Input, Switch, Tag, Typography } from 'antd';
import { useEffect } from 'react';
import { api } from '../../../api';
import useAsyncList from '../../../hooks/useAsyncList';

export function useSettingsLoader(url, form) {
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

export function LifecycleSection({ title, stages, setStages }) {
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