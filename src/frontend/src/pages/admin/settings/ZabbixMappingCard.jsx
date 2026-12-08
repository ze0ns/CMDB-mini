// ZabbixMappingCard: вынесено из Settings.jsx (декомпозиция, шаг 5).
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { App as AntdApp, Button, Card, Input, Popconfirm, Space, Typography } from 'antd';
import { useState } from 'react';
import { api } from '../../../api';
import { useAuth } from '../../../auth';
import DataTable from '../../../components/DataTable';
import SearchSelect from '../../../components/SearchSelect';
import ErrorState from '../../../components/ErrorState';
import useAsyncList from '../../../hooks/useAsyncList';

export function ZabbixMappingCard() {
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