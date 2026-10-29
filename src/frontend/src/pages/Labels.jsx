import { PrinterOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  Select,
  Space,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';
import PageHeader from '../components/PageHeader';
import ErrorState from '../components/ErrorState';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { attrLabelItems, baseLabelItems, buildQrPayload, labelStamp } from '../lib/qrPayload';
import './labels.css';

// Массовая печать: PageSizeParam на сервере ограничен 500 — грузим первую
// страницу целиком (сортировка по имени) и предупреждаем, если КЕ больше.
const PAGE_LIMIT = 500;

function LabelCard({ ci, fields, defs, stamp }) {
  const items = [...baseLabelItems(ci), ...attrLabelItems(ci, fields, defs)];
  return (
    <div className="label-card">
      <QRCodeSVG
        value={buildQrPayload(items, stamp)}
        size={110}
        level="M"
        marginSize={2}
        title="QR-код объекта"
      />
      <div className="label-info">
        <div className="label-name">{ci.name}</div>
        {items
          .filter((i) => i.key !== 'name')
          .map((i) => (
            <div key={i.key || `${i.label}:${i.value}`}>
              {i.label}: {String(i.value)}
            </div>
          ))}
      </div>
    </div>
  );
}

/**
 * Массовая печать этикеток КЕ: условие — тип КЕ; на этикетке QR (та же
 * payload-конвенция, что в карточке) и дополнительные поля из атрибутов
 * выбранного типа (чекбоксы). Печать — window.print() + @media print
 * (labels.css): печатается только лист этикеток.
 */
export default function Labels() {
  useDocumentTitle('Этикетки КЕ');
  const { message } = AntdApp.useApp();
  const [typeCode, setTypeCode] = useState(undefined);
  const [fields, setFields] = useState([]);

  const types = useAsyncList(
    (signal) => api('/api/ci/types', { signal }),
    [],
    { initial: [] },
  );
  // Список типов отдаётся как CITypeDetail — attribute_defs уже внутри.
  const type = (types.data || []).find((t) => t.code === typeCode);
  const defsList = type?.attribute_defs ?? [];

  // КЕ выбранного типа: одна выборка до 500 (PageSizeParam le=500).
  const cis = useAsyncList(
    (signal) =>
      typeCode
        ? api(`/api/ci?type=${typeCode}&page_size=${PAGE_LIMIT}&sort=name`, { signal })
        : Promise.resolve(null),
    [typeCode],
    { initial: null },
  );

  const rows = cis.data?.items ?? [];
  const total = cis.data?.total ?? 0;

  // Штамп партии: один на весь набор, пересобирается при смене условий
  // (данные/поля/тип в deps — осознанная «нелогичная» зависимость).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stamp = useMemo(() => labelStamp(), [cis.data, fields, typeCode]);

  const toggleField = (key, checked) =>
    setFields((prev) => (checked ? [...prev, key] : prev.filter((k) => k !== key)));

  const doPrint = () => {
    if (!rows.length) {
      message.warning('Нет КЕ для печати');
      return;
    }
    window.print();
  };

  return (
    <>
      {/* Шапка и пульт условий — не печатаются (labels.css .no-print). */}
      <div className="no-print">
        <PageHeader
          title="Этикетки КЕ"
          breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Этикетки КЕ' }]}
          extra={
            <Space>
              <Button icon={<ReloadOutlined />} onClick={() => cis.reload?.()}>
                Обновить
              </Button>
              <Button
                type="primary"
                icon={<PrinterOutlined />}
                disabled={!rows.length}
                onClick={doPrint}
              >
                Печать
              </Button>
            </Space>
          }
        />

        <Space direction="vertical" size="small" style={{ width: '100%', marginBottom: 16 }}>
          <Space wrap>
            <Typography.Text type="secondary">Условия:</Typography.Text>
            <Select
              allowClear
              showSearch
              aria-label="Тип КЕ для этикеток"
              placeholder="Тип КЕ"
              optionFilterProp="label"
              style={{ minWidth: 240 }}
              value={typeCode}
              onChange={(v) => {
                setTypeCode(v || undefined);
                setFields([]);
              }}
              options={(types.data || []).map((t) => ({ value: t.code, label: t.name }))}
            />
            {type && (
              <Typography.Text type="secondary">
                КЕ: {total > PAGE_LIMIT ? `>${PAGE_LIMIT}` : total}
              </Typography.Text>
            )}
          </Space>

          {type && defsList.length > 0 && (
            <Space wrap>
              <Typography.Text type="secondary">Доп. поля:</Typography.Text>
              {defsList.map((d) => (
                <Checkbox
                  key={d.key}
                  checked={fields.includes(d.key)}
                  onChange={(e) => toggleField(d.key, e.target.checked)}
                >
                  {d.label}
                </Checkbox>
              ))}
            </Space>
          )}

          {type && total > PAGE_LIMIT && (
            <Alert
              type="warning"
              showIcon
              message={`КЕ этого типа: ${total} — печатаются первые ${PAGE_LIMIT} (сортировка по имени)`}
            />
          )}
        </Space>
      </div>

      {cis.error ? (
        <ErrorState error={cis.error} onRetry={() => cis.reload?.()} />
      ) : !typeCode ? (
        <Typography.Text type="secondary">
          Выберите тип КЕ — этикетки появятся здесь.
        </Typography.Text>
      ) : rows.length === 0 ? (
        <Typography.Text type="secondary">КЕ этого типа не найдены.</Typography.Text>
      ) : (
        <div className="label-sheet">
          <div className="label-grid">
            {rows.map((ci) => (
              <LabelCard key={ci.id} ci={ci} fields={fields} defs={defsList} stamp={stamp} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
