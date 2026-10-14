import { ArrowLeftOutlined, PrinterOutlined } from '@ant-design/icons';
import { Button, Space, Spin, Typography } from 'antd';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import ErrorState from '../components/ErrorState';
import useAsyncList from '../hooks/useAsyncList';
import { fmtDate as fmtDateLib, fmtDateTime } from '../lib/format';

// Печатная форма акта приёма-передачи оборудования по записи перемещения КЕ.
// Страница вынесена из AppLayout: печатается только сам бланк (см. CSS
// .movement-act-* и @media print в index.css).
// §11.1: форматирование — только из lib/format; при отсутствии даты — пропуск бланка.
const fmtDate = (v) => (v ? fmtDateLib(v) : '«___» __________ 20___ г.');

function PersonBlock({ title, person }) {
  return (
    <div className="act-person">
      <div className="act-person-title">{title}</div>
      <table className="act-person-table">
        <tbody>
          <tr>
            <td>ФИО</td>
            <td>{person?.full_name || '_________________________'}</td>
          </tr>
          <tr>
            <td>Должность</td>
            <td>{person?.position || '_________________________'}</td>
          </tr>
          <tr>
            <td>Подразделение</td>
            <td>{person?.department || '_________________________'}</td>
          </tr>
          <tr>
            <td>Подпись</td>
            <td>_________________________</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default function MovementAct() {
  const { id, movementId } = useParams();
  const navigate = useNavigate();

  // R1-2: abort + seq-guard; reload — кнопка «Повторить» в ErrorState.
  const { data, error, reload } = useAsyncList(
    (signal) => api(`/api/ci/${id}/movements/${movementId}/act`, { signal }),
    [id, movementId],
    { initial: null },
  );

  if (error) {
    return (
      <div style={{ padding: 24 }}>
        <ErrorState title="Не удалось загрузить акт" error={error} onRetry={reload} />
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
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate(`/ci/${id}`)}>
            К карточке КЕ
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

        <h1 className="act-title">АКТ ПРИЁМА-ПЕРЕДАЧИ ОБОРУДОВАНИЯ</h1>
        <div className="act-subtitle">
          {data.act_number ? `№ ${data.act_number}` : '№ ______'} от {fmtDate(data.act_date)}
          {data.city ? `, ${data.city}` : ''}
        </div>

        {data.reason ? (
          <p className="act-paragraph">
            Основание: <strong>{data.reason}</strong>
          </p>
        ) : null}

        <p className="act-paragraph">
          Настоящий акт составлен о передаче следующего оборудования:
        </p>

        <table className="act-table">
          <thead>
            <tr>
              <th style={{ width: 36 }}>№</th>
              <th>Наименование</th>
              <th style={{ width: 130 }}>Тип</th>
              <th style={{ width: 130 }}>Серийный номер</th>
              <th style={{ width: 130 }}>Инвентарный номер</th>
              <th style={{ width: 60 }}>Кол-во</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>1</td>
              <td>
                {data.ci.name}
                {data.ci.description ? (
                  <div className="act-muted">{data.ci.description}</div>
                ) : null}
              </td>
              <td>{data.ci.type_name || '—'}</td>
              <td>{data.ci.serial_number || '—'}</td>
              <td>{data.ci.inventory_number || '—'}</td>
              <td>{data.ci.quantity}</td>
            </tr>
          </tbody>
        </table>

        <p className="act-paragraph">
          Состояние / комплектность: <strong>{data.condition || '_________________'}</strong>
        </p>

        <div className="act-persons">
          <PersonBlock title="Сдал (передал)" person={data.from_person} />
          <PersonBlock title="Принял" person={data.to_person} />
        </div>

        <p className="act-paragraph act-muted">
          Оборудование передал представитель ИТ: {data.moved_by || '—'}. Оформлено{' '}
          {fmtDateTime(data.created_at)}.
        </p>

        <div className="act-signatures">
          <div>Сдал: _________________________ / ______________________ /</div>
          <div>Принял: _______________________ / ______________________ /</div>
        </div>
      </div>

      <Typography.Paragraph className="movement-act-hint" type="secondary">
        Для сохранения в PDF выберите в диалоге печати «Сохранить как PDF».
      </Typography.Paragraph>
    </div>
  );
}
