// Сборка данных этикетки КЕ (lib/qrPayload.js): стандартные строки,
// доп. атрибуты, payload QR (конвенция IdentityQr).
import { describe, expect, it } from 'vitest';
import {
  attrLabelItems,
  baseLabelItems,
  BASE_LABEL_FIELDS,
  buildQrPayload,
  hasValue,
} from '../lib/qrPayload';

describe('qrPayload', () => {
  it('BASE_LABEL_FIELDS: ключи совпадают с baseLabelItems (все поля управляемы)', () => {
    const ci = { id: 5, name: 'PC', attributes: {} };
    const keys = baseLabelItems(ci).map((i) => i.key);
    expect(keys).toEqual(BASE_LABEL_FIELDS.map((f) => f.key));
  });

  it('baseLabelItems: инв. № из исторических ключей, fallback — ID КЕ', () => {
    const base = baseLabelItems({ id: 7, name: 'PC-1', attributes: { inv_no: '123' } });
    expect(base.find((i) => i.key === 'inv').value).toBe('123');
    const fb = baseLabelItems({ id: 9, name: 'PC-2', attributes: {} }).find(
      (i) => i.key === 'inv',
    );
    expect(fb.value).toBe(9);
  });

  it('attrLabelItems: подпись из конструктора типа, пустые отбрасываются', () => {
    const defs = [{ key: 'serial', label: 'Серийный номер' }, { key: 'loc', label: 'Локация' }];
    const ci = { id: 1, attributes: { serial: 'SN-1', loc: '  ' } };
    const items = attrLabelItems(ci, ['serial', 'loc'], defs);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({ key: 'serial', label: 'Серийный номер', value: 'SN-1' });
    // без конструктора — подписи из CI_QR_ATTR_LABELS, затем сам ключ
    const items2 = attrLabelItems({ id: 1, attributes: { model: 'HP' } }, ['model'], []);
    expect(items2[0].label).toBe('Модель');
    const items3 = attrLabelItems({ id: 1, attributes: { unknown_k: 'v' } }, ['unknown_k'], []);
    expect(items3[0].label).toBe('unknown_k');
  });

  it('hasValue отбрасывает null/undefined/пустые строки, но не 0/false', () => {
    expect(hasValue(0)).toBe(true);
    expect(hasValue(false)).toBe(true);
    expect(hasValue('')).toBe(false);
    expect(hasValue(null)).toBe(false);
  });

  it('buildQrPayload: пары «label: value» + штамп, пустые пропущены', () => {
    const items = [
      { key: 'name', label: 'Имя', value: 'PC-1' },
      { key: 'inv', label: 'Инвентарный номер', value: '' },
      { key: 'loc', label: 'Локация', value: 'Краснодар' },
    ];
    const payload = buildQrPayload(items, '01.01.2026 10:00:00');
    expect(payload).toBe('Имя: PC-1\nЛокация: Краснодар\nСформирован: 01.01.2026 10:00:00');
  });
});
