import { Alert, Spin, Typography } from 'antd';
import { api } from '../api';
import useAsyncList from '../hooks/useAsyncList';

// «Что на нём числится»: сводка по КЕ, закреплённым за выбранным
// сотрудником. Используется в модалках перемещения (одиночной и
// групповой) сразу под пикером сотрудника.
// Второстепенная информация: ошибка загрузки не должна мешать самому
// перемещению — в отказе просто ничего не показываем.
const MAX_NAMES = 10;

export default function EmployeeCisSummary({ employeeId }) {
  const { data, loading, error } = useAsyncList(
    (signal) =>
      employeeId
        ? api(`/api/employees/${employeeId}/cis?page_size=50`, { signal })
        : Promise.resolve(null),
    [employeeId],
    { initial: null },
  );

  if (!employeeId || error) return null;
  if (!data && loading) {
    return (
      <div style={{ marginBottom: 12 }}>
        <Spin size="small" />{' '}
        <Typography.Text type="secondary">Проверяем закрепления…</Typography.Text>
      </div>
    );
  }
  if (!data) return null;

  const total = data.total ?? 0;
  const rows = data.items ?? [];
  if (!total) {
    return (
      <Alert
        type="info"
        showIcon
        size="small"
        style={{ marginBottom: 12 }}
        message="За сотрудником не числится ни одной КЕ."
      />
    );
  }
  const shown = Math.min(rows.length, MAX_NAMES);
  const names = rows
    .slice(0, shown)
    .map((r) => r.name)
    .join(', ');
  return (
    <Alert
      type="info"
      showIcon
      size="small"
      style={{ marginBottom: 12 }}
      message={`За сотрудником числится КЕ: ${total}`}
      description={total > shown ? `${names}, … ещё ${total - shown}` : names}
    />
  );
}
