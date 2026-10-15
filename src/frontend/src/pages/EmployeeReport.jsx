import { ArrowLeftOutlined, PrinterOutlined } from '@ant-design/icons';
import { Button, Space, Spin } from 'antd';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import ErrorState from '../components/ErrorState';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { fmtDate, fmtDateTime } from '../lib/format';
import { STATUS_META } from '../status';

// Печатная ведомость ИТ-активов, закреплённых за сотрудником (справочник
// «Сотрудники» -> drawer -> «Печать ведомости»). Страница вне AppLayout,
// как акт перемещения: печатается только бланк (классы .movement-act* +
// @media print в index.css).
export default function EmployeeReport() {
  const { id } = useParams();
  const navigate = useNavigate();

  // R1-2: abort + seq-guard; «Повторить» при отказе — в ErrorState.
  const { data, error, reload } = useAsyncList(
    (signal) => api(`/api/employees/${id}/report`, { signal }),
    [id],
    { initial: null },
  );
  useDocumentTitle('Ведомость закрепления');

  if (error) {
    return (
      <div style={{ padding: 24 }}>
        <ErrorState title="Не удалось загрузить ведомость" error={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="center-block">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div className="movement-act-wrap">
      <div className="movement-act-toolbar">
        <Space>
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/employees')}>
            К сотрудникам
          </Button>
          <Button type="primary" icon={<PrinterOutlined />} onClick={() => window.print()}>
            Печать
          </Button>
        </Space>
      </div>

      <div className="movement-act">
        <div className="act-header">
          <div className="act-org">{data.organization || 'Организация'}</div>
        </div>

        <h1 className="act-title">ВЕДОМОСТЬ ИТ-АКТИВОВ, ЗАКРЕПЛЁННЫХ ЗА СОТРУДНИКОМ</h1>
        <div className="act-subtitle">
          от {fmtDate(data.generated_at)}
          {data.city ? `, ${data.city}` : ''}
        </div>

        <p className="act-paragraph">
          Ответственный: <strong>{data.full_name}</strong>
          {data.position ? `, ${data.position}` : ''}
          {data.department ? ` (${data.department})` : ''}
        </p>

        <table className="act-table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>№</th>
              <th>Наименование</th>
              <th style={{ width: 130 }}>Тип</th>
              <th style={{ width: 130 }}>Статус</th>
              <th style={{ width: 120 }}>Серийный номер</th>
              <th style={{ width: 120 }}>Инвентарный номер</th>
            </tr>
          </thead>
          <tbody>
            {data.items.length ? (
              data.items.map((it, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>
                    {it.name}
                    {it.description ? <div className="act-muted">{it.description}</div> : null}
                  </td>
                  <td>{it.type_name || '—'}</td>
                  <td>{STATUS_META[it.status]?.label || it.status}</td>
                  <td>{it.serial_number || '—'}</td>
                  <td>{it.inventory_number || '—'}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="act-muted">
                  Закреплённые КЕ отсутствуют
                </td>
              </tr>
            )}
          </tbody>
        </table>

        <p className="act-paragraph">
          Итого: <strong>{data.items.length}</strong> ед.
        </p>

        <div className="act-signatures">
          <div>Ответственный: _________________________ / ______________________ /</div>
          <div>Составил: _______________________________ / ______________________ /</div>
        </div>

        <p className="act-paragraph act-muted">
          Сформировано в CMDB Портал {fmtDateTime(data.generated_at)}.
        </p>
      </div>
    </div>
  );
}
