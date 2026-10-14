import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { Empty, Spin, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';
import DataTable from './DataTable';

// Таблица со сворачиваемой группировкой строк по ключу.
// Используется в режиме «группировать по типу» в реестрах КЕ и ИТ-активов.
export default function GroupedTable({
  columns,
  rows,
  rowKey = 'id',
  groupKey,
  groupLabel,
  groupOrder,
  loading = false,
  onRow,
  emptyText = 'Нет данных',
}) {
  const groups = useMemo(() => {
    const map = new Map();
    for (const row of rows) {
      const key = groupKey(row);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }
    return map;
  }, [rows, groupKey]);

  const keys = useMemo(() => {
    const list = [...groups.keys()];
    if (groupOrder && groupOrder.length) {
      const pos = (key) => {
        const i = groupOrder.indexOf(key);
        return i === -1 ? groupOrder.length : i;
      };
      list.sort((a, b) => pos(a) - pos(b));
    }
    return list;
  }, [groups, groupOrder]);

  const [collapsed, setCollapsed] = useState(() => new Set());
  const toggle = (key) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (!loading && keys.length === 0) {
    return <Empty description={emptyText} />;
  }

  return (
    <Spin spinning={loading}>
      {keys.map((key) => {
        const items = groups.get(key);
        const isCollapsed = collapsed.has(key);
        return (
          <div
            key={String(key)}
            className="grouped-table-group"
            style={{
              marginBottom: 12,
              border: '1px solid #f0f0f0',
              borderRadius: 8,
              overflow: 'hidden',
            }}
          >
            <div
              onClick={() => toggle(key)}
              className="grouped-table-header"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                background: '#fafafa',
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              {isCollapsed ? <RightOutlined /> : <DownOutlined />}
              <Typography.Text strong>{groupLabel(key, items)}</Typography.Text>
              <Tag color="blue">{items.length}</Tag>
            </div>
            {!isCollapsed && (
              <DataTable
                size="small"
                rowKey={rowKey}
                columns={columns}
                dataSource={items}
                pagination={false}
                onRow={onRow}
              />
            )}
          </div>
        );
      })}
    </Spin>
  );
}
