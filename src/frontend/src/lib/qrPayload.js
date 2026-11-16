// Сборка данных этикетки КЕ (страница Labels.jsx; файлы домена КЕ/CICard не
// трогаем): стандартные строки, выбранные атрибуты типа, payload QR.
//
// Конвенция payload — как в IdentityQr (карточка КЕ): пары «Подпись:
// значение», пустые строки отбрасываются, последняя строка — штамп
// «Сформирован: …». Для этикеток штамп один на партию (массовое
// формирование в один момент).
import { CI_QR_ATTR_LABELS } from '../qrFields';
import { fmtStamp } from './format';

// Есть ли у поля содержимое (пустые строки/null отбрасываются и в QR, и
// в инфо-блоке этикетки — как в карточке).
export function hasValue(v) {
  return v !== null && v !== undefined && String(v).trim() !== '';
}

// Управляемые поля этикетки (чекбоксы страницы Labels): все строки —
// вкл/выкл, включая ID КЕ. Порядок = порядок на этикетке и в QR.
export const BASE_LABEL_FIELDS = [
  { key: 'name', label: 'Имя' },
  { key: 'id', label: 'ID КЕ' },
  { key: 'inv', label: 'Инвентарный номер' },
];

/**
 * Стандартные строки этикетки: Имя, ID КЕ, Инвентарный номер.
 * Инв. № — исторические ключи атрибутов (inv, inv_no, inventory_no),
 * fallback — ID КЕ (та же семантика, что в QR-панели карточки).
 */
export function baseLabelItems(ci) {
  const attrs = ci.attributes || {};
  return [
    { key: 'name', label: 'Имя', value: ci.name },
    { key: 'id', label: 'ID КЕ', value: ci.id },
    {
      key: 'inv',
      label: 'Инвентарный номер',
      value: attrs.inv ?? attrs.inv_no ?? attrs.inventory_no ?? ci.id,
    },
  ];
}

/**
 * Выбранные пользователем (чекбоксы) атрибуты типа КЕ.
 * Подпись: label из конструктора типа, иначе CI_QR_ATTR_LABELS, иначе ключ.
 * Пустые значения отбрасываются.
 */
export function attrLabelItems(ci, fields = [], defs = []) {
  const labels = new Map(defs.map((d) => [d.key, d.label]));
  const attrs = ci.attributes || {};
  return fields
    .map((k) => ({
      key: k,
      label: labels.get(k) || CI_QR_ATTR_LABELS[k] || k,
      value: attrs[k],
    }))
    .filter((i) => hasValue(i.value));
}

/** Payload QR: пары «Подпись: значение» + строка штампа (конвенция IdentityQr). */
export function buildQrPayload(items, stamp) {
  const lines = items
    .filter((i) => hasValue(i.value))
    .map((i) => `${i.label}: ${i.value}`);
  lines.push(`Сформирован: ${stamp}`);
  return lines.join('\n');
}

/** Штамп партии (метка формирования набора этикеток). */
export function labelStamp() {
  return fmtStamp(new Date());
}
