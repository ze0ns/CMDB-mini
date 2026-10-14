import { Skeleton, Table } from 'antd';

// Единая таблица реестров (P1-3/P1-5): горизонтальный скролл на узких экранах
// (scroll.x по умолчанию), «Всего: N» в пагинации, скелетон вместо «прыжка»
// контента при первой загрузке. Поддерживает серверную сортировку (P1-4):
// страницы передают sorter/сортOrder в колонках и onChange — как в antd Table.
export default function DataTable({
  columns,
  dataSource,
  rowKey = 'id',
  loading = false,
  size = 'middle',
  scroll,
  pagination,
  onChange,
  onRow,
  emptyText = 'Нет данных',
  skeletonRows = 8,
  ...rest
}) {
  const hasRows = Array.isArray(dataSource) && dataSource.length > 0;

  // Скелетон при самой первой загрузке (нет данных — фиксированный блок
  // вместо таблицы, CLS → 0). При обновлении с уже загруженными строками
  // antd показывает штатный оверлей, таблица не «прыгает».
  if (loading && !hasRows) {
    return (
      <div
        className="data-table-skeleton"
        style={{
          border: '1px solid #f0f0f0',
          borderRadius: 8,
          padding: 16,
          background: '#fff',
        }}
      >
        <Skeleton active title={{ width: '100%' }} paragraph={{ rows: skeletonRows, width: '100%' }} />
      </div>
    );
  }

  let paginationProps;
  if (pagination && pagination !== false) {
    paginationProps = {
      showSizeChanger: true,
      showTotal: (t) => `Всего: ${t}`,
      ...pagination,
    };
  } else {
    // R1-4: pagination={false} (детейловые/вложенные таблицы) — без пагинации
    // и без «Всего:» (всё помещается); undefined не используется — явное false.
    paginationProps = false;
  }

  return (
    <Table
      rowKey={rowKey}
      size={size}
      loading={loading}
      columns={columns}
      dataSource={dataSource}
      scroll={scroll ?? { x: 'max-content' }}
      onChange={onChange}
      onRow={onRow}
      pagination={paginationProps}
      locale={{ emptyText }}
      {...rest}
    />
  );
}