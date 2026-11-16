// Адаптация этикеток под размер (lib/labelSize.js): пресеты, клип мм,
// расчёт QR/шрифтов/карточки, CSS-переменные печати.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LABEL_SIZE,
  clampMm,
  cssVars,
  findPresetKey,
  labelLayout,
} from '../lib/labelSize';

describe('labelSize', () => {
  it('clampMm: округляет и держит в границах, мусор → undefined', () => {
    expect(clampMm(69.6, [30, 120])).toBe(70);
    expect(clampMm(5, [30, 120])).toBe(30);
    expect(clampMm(999, [30, 120])).toBe(120);
    expect(clampMm('abc', [30, 120])).toBeUndefined();
  });

  it('labelLayout: дефолт 70×36 → читаемые px и QR в мм', () => {
    const l = labelLayout(DEFAULT_LABEL_SIZE);
    expect(l.width_mm).toBe(70);
    expect(l.height_mm).toBe(36);
    expect(l.qrMm).toBe(19.8); // min(w,h)*0.55
    expect(l.qrPx).toBe(71); // round(19.8 * 3.6)
    expect(l.cardPx).toBe(252);
  });

  it('labelLayout: масштабирование — больше этикетка → крупнее шрифт, меньше → мельче (клип)', () => {
    const big = labelLayout({ width_mm: 105, height_mm: 57 });
    const small = labelLayout({ width_mm: 38, height_mm: 21 });
    expect(big.namePx).toBeGreaterThan(DEFAULT_LABEL_SIZE.height_mm / 36 * 14 - 1);
    expect(big.namePx).toBeLessThanOrEqual(22);
    expect(small.namePx).toBeGreaterThanOrEqual(11); // клип снизу
    expect(small.textPx).toBeGreaterThanOrEqual(10);
    // QR на крупных этикетках ограничен сверху
    expect(big.qrMm).toBeLessThanOrEqual(28);
  });

  it('labelLayout: мусор откатывается на дефолт, за границей — клип', () => {
    const l = labelLayout({ width_mm: 9999, height_mm: null });
    expect(l.width_mm).toBe(120); // клип по верхней границе
    expect(l.height_mm).toBe(DEFAULT_LABEL_SIZE.height_mm); // мусор → дефолт
  });

  it('findPresetKey: точное совпадение → ключ пресета, иначе custom', () => {
    expect(findPresetKey({ width_mm: 100, height_mm: 50 })).toBe('a4_18');
    expect(findPresetKey({ width_mm: 82, height_mm: 41 })).toBe('custom');
  });

  it('cssVars: мм для печати + px для экрана', () => {
    const v = cssVars(labelLayout({ width_mm: 70, height_mm: 36 }));
    expect(v['--label-w']).toBe('70mm');
    expect(v['--label-h']).toBe('36mm');
    expect(v['--label-qr']).toBe('19.8mm');
    expect(v['--label-card-px']).toBe('252px');
  });
});
