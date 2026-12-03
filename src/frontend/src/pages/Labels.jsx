import {
  PrinterOutlined,
  ReloadOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  Input,
  InputNumber,
  Select,
  Space,
  Typography,
} from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../api';
import PageHeader from '../components/PageHeader';
import ErrorState from '../components/ErrorState';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { STATUS_META } from '../status';
import { attrLabelItems, baseLabelItems, BASE_LABEL_FIELDS, buildQrPayload, hasValue, labelStamp } from '../lib/qrPayload';
import {
  DEFAULT_FONT_SCALE,
  DEFAULT_LABEL_SIZE,
  FONT_SCALE_RANGE,
  H_LIMITS,
  LABEL_PRESETS,
  W_LIMITS,
  clampMm,
  cssVars,
  findPresetKey,
  labelLayout,
} from '../lib/labelSize';
import './labels.css';

// Массовая печать: PageSizeParam на сервере ограничен 500 — грузим первую
// страницу целиком (сортировка по имени) и предупреждаем, если КЕ больше.
const PAGE_LIMIT = 500;

function LabelCard({ ci, baseSelected, fields, defs, stamp, layout }) {
  // Поля этикетки: выбранные базовые (Имя/ID/инв. №) + отмеченные
  // атрибуты типа. Снятое поле исчезает и из инфо-блока, и из QR.
  const items = [
    ...baseLabelItems(ci).filter((i) => baseSelected.includes(i.key)),
    ...attrLabelItems(ci, fields, defs),
  ];
  // Инвентарный номер — отдельной строкой ВНИЗУ ПО ЦЕНТРУ (печатная
  // форма): крупнейшая машиночитаемая подпись под QR. Fallback — ID КЕ
  // (та же семантика, что и раньше). QR кодирует его как обычное поле.
  const invItem = items.find((i) => i.key === 'inv');
  return (
    <div className="label-card">
      <div className="label-main">
        {/* Размер QR из layout: смена размера этикетки перегенерирует код
            мгновенно (перерисовка по props), payload не зависит от размера. */}
        <QRCodeSVG
          value={buildQrPayload(items, stamp)}
          size={layout.qrPx}
          level="M"
          marginSize={2}
          title="QR-код объекта"
          className="label-qr"
        />
        <div
          className="label-info"
          style={{ fontSize: layout.textPx, lineHeight: 1.45 }}
        >
          {baseSelected.includes('name') && (
            <div className="label-name" style={{ fontSize: layout.namePx }}>
              {ci.name}
            </div>
          )}
          {items
            .filter((i) => i.key !== 'name' && i.key !== 'inv')
            .map((i) => (
              <div key={i.key || `${i.label}:${i.value}`}>
                {i.label}: {String(i.value)}
              </div>
            ))}
        </div>
      </div>
      {invItem && hasValue(invItem.value) && (
        <div className="label-inv" style={{ fontSize: layout.textPx }}>
          {String(invItem.value)}
        </div>
      )}
    </div>
  );
}

/**
 * Массовая печать этикеток КЕ: условие — тип КЕ; на этикетке QR (тот же
 * payload-конвенция, что в карточке) и дополнительные поля из атрибутов
 * выбранного типа (чекбоксы). Печать — window.print() + @media print
 * (labels.css): печатается только лист этикеток.
 *
 * Размер этикетки: пресеты A4/свой (мм); применяется мгновенно (QR,
 * шрифты и сетка пересчитываются), кнопка «Сохранить как по умолчанию»
 * пишет настройку в backend (admin) — новые сессии откроются с ней.
 */
export default function Labels() {
  useDocumentTitle('Этикетки КЕ');
  const { message } = AntdApp.useApp();
  const [typeCode, setTypeCode] = useState(undefined);
  const [fields, setFields] = useState([]);
  const [size, setSize] = useState(DEFAULT_LABEL_SIZE);
  const [userChangedSize, setUserChangedSize] = useState(false);
  const [savingSize, setSavingSize] = useState(false);
  // Масштаб шрифта этикетки, % (60–200, 100 = адаптированный базовый)
  const [fontScale, setFontScale] = useState(DEFAULT_FONT_SCALE);
  const [userChangedFont, setUserChangedFont] = useState(false);
  // Поля этикетки: все управляемые, дефолт — как историческая этикетка
  // (Имя + ID КЕ + инвентарный №)
  const [baseSelected, setBaseSelected] = useState(BASE_LABEL_FIELDS.map((f) => f.key));

  const types = useAsyncList(
    (signal) => api('/api/ci/types', { signal }),
    [],
    { initial: [] },
  );
  // Список типов отдаётся как CITypeDetail — attribute_defs уже внутри.
  // useMemo: стабильная ссылка для fieldOptions (exhaustive-deps).
  const type = (types.data || []).find((t) => t.code === typeCode);
  const defsList = useMemo(() => type?.attribute_defs ?? [], [type]);

  // Локации для фильтра (те же значения, что в глобальном фильтре реестра).
  const locMeta = useAsyncList((signal) => api('/api/ci/meta', { signal }), [], {
    initial: null,
  });
  const [location, setLocation] = useState(undefined);
  // Фильтр по конкретному полю КЕ (например, «Ответственный» или «Номер»):
  // серверный field+value (подстрока), поля типа — из конструктора.
  const [fieldKey, setFieldKey] = useState(undefined);
  const [fieldValue, setFieldValue] = useState('');
  const fieldValueDeb = useDebouncedValue(fieldValue);

  // КЕ выбранного типа (+ локация + поле): одна выборка до 500.
  const cis = useAsyncList(
    (signal) => {
      if (!typeCode) return Promise.resolve(null);
      const params = new URLSearchParams({
        type: typeCode,
        page_size: String(PAGE_LIMIT),
        sort: 'name',
      });
      if (location) params.set('location', location);
      if (fieldKey && fieldValueDeb.trim()) {
        params.set('field', fieldKey);
        params.set('value', fieldValueDeb.trim());
      }
      return api(`/api/ci?${params}`, { signal });
    },
    [typeCode, location, fieldKey, fieldValueDeb],
    { initial: null },
  );

  // Размер по умолчанию (мм) из настроек; применяем один раз, пока
  // пользователь сам не выбрал размер (до этого — не перетираем выбор).
  const sizeCfg = useAsyncList(
    (signal) => api('/api/admin/integrations/labels', { signal }),
    [],
    { initial: null },
  );
  useEffect(() => {
    const cfg = sizeCfg.data;
    if (cfg?.width_mm && cfg?.height_mm && !userChangedSize) {
      setSize({ width_mm: cfg.width_mm, height_mm: cfg.height_mm });
    }
    if (Number.isFinite(cfg?.font_scale) && !userChangedFont) {
      setFontScale(cfg.font_scale);
    }
  }, [sizeCfg.data, userChangedSize, userChangedFont]);

  const rows = cis.data?.items ?? [];
  const total = cis.data?.total ?? 0;

  const layout = useMemo(() => labelLayout(size, fontScale), [size, fontScale]);

  // Штамп партии: один на весь набор, пересобирается при смене условий
  // (данные/поля/тип в deps — осознанная «нелогичная» зависимость).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stamp = useMemo(() => labelStamp(), [cis.data, fields, typeCode]);

  const applyPreset = (key) => {
    const p = LABEL_PRESETS.find((x) => x.key === key);
    if (p && p.width_mm && p.height_mm) {
      setUserChangedSize(true);
      setSize({ width_mm: p.width_mm, height_mm: p.height_mm });
    }
  };

  const applyCustom = (part) => {
    setUserChangedSize(true);
    setSize((prev) => {
      const next = {
        width_mm: part.width_mm !== undefined ? clampMm(part.width_mm, W_LIMITS) : prev.width_mm,
        height_mm: part.height_mm !== undefined ? clampMm(part.height_mm, H_LIMITS) : prev.height_mm,
      };
      return {
        width_mm: next.width_mm || prev.width_mm,
        height_mm: next.height_mm || prev.height_mm,
      };
    });
  };

  const applyFontScale = (v) => {
    setUserChangedFont(true);
    const fs = clampMm(v, FONT_SCALE_RANGE);
    setFontScale(fs === undefined ? DEFAULT_FONT_SCALE : fs);
  };

  const saveDefault = async () => {
    setSavingSize(true);
    try {
      await api('/api/admin/integrations/labels', {
        method: 'PUT',
        body: {
          width_mm: size.width_mm,
          height_mm: size.height_mm,
          font_scale: fontScale,
        },
      });
      message.success(
        `По умолчанию: ${size.width_mm}×${size.height_mm} мм, шрифт ${fontScale}%`,
      );
    } catch (e) {
      message.error(
        e.status === 403
          ? 'Менять настройки по умолчанию может только администратор (применено локально)'
          : e.message,
      );
    } finally {
      setSavingSize(false);
    }
  };

  const toggleField = (key, checked) =>
    setFields((prev) => (checked ? [...prev, key] : prev.filter((k) => k !== key)));

  const toggleBase = (key, checked) =>
    setBaseSelected((prev) => (checked ? [...prev, key] : prev.filter((k) => k !== key)));

  // Поля фильтра: системные (ответственный/имя/номер/статус) + атрибуты
  // выбранного типа из конструктора (без дублей ключей).
  const fieldOptions = useMemo(() => {
    const base = [
      { value: 'managed_by', label: 'Ответственный' },
      { value: 'name', label: 'Имя' },
      { value: 'inv', label: 'Инвентарный №' },
      { value: 'status', label: 'Статус' },
    ];
    const seen = new Set(base.map((o) => o.value));
    const attrs = defsList
      .filter((d) => !seen.has(d.key))
      .map((d) => ({ value: d.key, label: d.label }));
    return [...base, ...attrs];
  }, [defsList]);

  // Статус — enum: значение в фильтр уходит ключом (in_service), поэтому
  // для него Select с русскими подписями вместо текстового поля.
  const statusOptions = useMemo(
    () => Object.entries(STATUS_META).map(([value, m]) => ({ value, label: m.label })),
    [],
  );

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
                // атрибуты у нового типа другие — фильтр по полю сбрасываем
                setFieldKey(undefined);
                setFieldValue('');
              }}
              options={(types.data || []).map((t) => ({ value: t.code, label: t.name }))}
            />
            {type && (
              <Typography.Text type="secondary">
                КЕ: {total > PAGE_LIMIT ? `>${PAGE_LIMIT}` : total}
              </Typography.Text>
            )}
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              aria-label="Локация для этикеток"
              placeholder="Локация (все)"
              style={{ minWidth: 190 }}
              value={location}
              onChange={setLocation}
              options={(locMeta.data?.locations ?? []).map((l) => ({ value: l, label: l }))}
            />
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              aria-label="Поле фильтра для этикеток"
              placeholder="Поле (все)"
              style={{ minWidth: 190 }}
              value={fieldKey}
              onChange={(v) => {
                // значение привязано к полю (enum-ключ vs произвольный текст)
                setFieldKey(v);
                setFieldValue('');
              }}
              disabled={!typeCode}
              options={fieldOptions}
            />
            {fieldKey === 'status' ? (
              <Select
                allowClear
                aria-label="Статус для этикеток"
                placeholder="Статус"
                style={{ width: 210 }}
                value={fieldValue || undefined}
                onChange={(v) => setFieldValue(v || '')}
                options={statusOptions}
              />
            ) : (
              <Input.Search
                allowClear
                aria-label="Значение поля для этикеток"
                placeholder="Значение поля"
                style={{ width: 210 }}
                value={fieldValue}
                onChange={(e) => setFieldValue(e.target.value)}
                disabled={!fieldKey}
              />
            )}
          </Space>

          <Space wrap>
            <Typography.Text type="secondary">Размер этикетки:</Typography.Text>
            <Select
              aria-label="Размер этикетки"
              placeholder="Размер"
              style={{ minWidth: 230 }}
              value={findPresetKey(size)}
              onChange={applyPreset}
              options={LABEL_PRESETS.map((p) => ({ value: p.key, label: p.label }))}
            />
            <InputNumber
              id="label-width-mm"
              aria-label="Ширина этикетки, мм"
              min={W_LIMITS[0]}
              max={W_LIMITS[1]}
              step={5}
              addonAfter="мм"
              style={{ width: 150 }}
              value={size.width_mm}
              onChange={(v) => applyCustom({ width_mm: v })}
            />
            <span aria-hidden>×</span>
            <InputNumber
              id="label-height-mm"
              aria-label="Высота этикетки, мм"
              min={H_LIMITS[0]}
              max={H_LIMITS[1]}
              step={5}
              addonAfter="мм"
              style={{ width: 150 }}
              value={size.height_mm}
              onChange={(v) => applyCustom({ height_mm: v })}
            />
            <InputNumber
              id="label-font-scale"
              aria-label="Размер шрифта этикетки, %"
              min={FONT_SCALE_RANGE[0]}
              max={FONT_SCALE_RANGE[1]}
              step={10}
              addonAfter="%"
              style={{ width: 140 }}
              value={fontScale}
              onChange={applyFontScale}
            />
            <Button
              icon={<SaveOutlined />}
              loading={savingSize}
              onClick={saveDefault}
              title="Сохранить как размер по умолчанию (админ)"
            >
              По умолчанию
            </Button>
          </Space>

          <Space wrap>
            <Typography.Text type="secondary">Поля этикетки:</Typography.Text>
            {BASE_LABEL_FIELDS.map((f) => (
              <Checkbox
                key={f.key}
                checked={baseSelected.includes(f.key)}
                onChange={(e) => toggleBase(f.key, e.target.checked)}
              >
                {f.label}
              </Checkbox>
            ))}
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
        <div className="label-sheet" style={cssVars(layout)}>
          <div className="label-grid">
            {rows.map((ci) => (
              <LabelCard
                key={ci.id}
                ci={ci}
                baseSelected={baseSelected}
                fields={fields}
                defs={defsList}
                stamp={stamp}
                layout={layout}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
