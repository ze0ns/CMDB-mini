// Размер этикеток КЕ (страница Labels.jsx): пресеты печатных листов A4,
// валидация «своего» размера и расчёт адаптации (QR, шрифты, карточка).
//
// Единицы: на печати — миллиметры (CSS-переменные --label-*: мм), на
// экране — px, пропорционально мм (3.6 px/мм — читаемо и соразмерно).
// Перегенерация автоматическая: все размеры выводятся из {width_mm,
// height_mm} чистой функцией labelLayout — смена состояния мгновенно
// перестраивает карточки и QR (payload QR не зависит от размера).

// Популярные листы самоклеящихся этикеток A4.
export const LABEL_PRESETS = [
  { key: 'a4_65', label: '38×21 мм — 65 на лист A4', width_mm: 38, height_mm: 21 },
  { key: 'a4_24', label: '70×36 мм — 24 на лист A4', width_mm: 70, height_mm: 36 },
  { key: 'a4_18', label: '100×50 мм — 18 на лист A4', width_mm: 100, height_mm: 50 },
  { key: 'a4_12', label: '105×57 мм — 12 на лист A4', width_mm: 105, height_mm: 57 },
  { key: 'custom', label: 'Свой размер', width_mm: null, height_mm: null },
];

export const W_LIMITS = [30, 120];
export const H_LIMITS = [15, 90];

export const DEFAULT_LABEL_SIZE = { width_mm: 70, height_mm: 36 };
const PX_PER_MM = 3.6;

// Масштаб шрифта этикетки, % от базового (адаптированного под размер).
// Хранится в настройке «labels» рядом с width/height.
export const FONT_SCALE_RANGE = [60, 200];
export const DEFAULT_FONT_SCALE = 100;

export function clamp(v, [min, max]) {
  return Math.min(max, Math.max(min, v));
}

/** Целые мм в границах; null/undefined/пустая строка → undefined (дефолт),
 *  прочий мусор/вне диапазона → клип к границе (InputNumber сам клипит). */
export function clampMm(v, limits) {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return Math.round(clamp(n, limits));
}

/** Пресет по сохранённому размеру (нет совпадения → 'custom'). */
export function findPresetKey(size) {
  const hit = LABEL_PRESETS.find(
    (p) =>
      p.key !== 'custom' &&
      p.width_mm === size.width_mm &&
      p.height_mm === size.height_mm,
  );
  return hit ? hit.key : 'custom';
}

/**
 * Адаптация верстки под размер этикетки.
 *   fontScale — масштаб шрифта в % (100 = базовый, 60–200); применяется
 *               ПОВЕРХ адаптации под размер, абсолютный клип шире
 *               базового (8–30 px), чтобы масштаб реально работал.
 *   qrMm      — сторона QR на печати (55% меньшей стороны, 14–28 мм);
 *   qrPx      — сторона QR на экране;
 *   namePx    — шрифт имени (экран);
 *   textPx    — шрифт строк (экран);
 *   nameMm/textMm — те же шрифты для печати (мм, для CSS-переменных);
 *   cardPx    — ширина карточки на экране (min 240 — читаемость);
 *   gridMinPx — minmax колонки сетки.
 */
export function labelLayout({ width_mm, height_mm }, fontScale = DEFAULT_FONT_SCALE) {
  const w = clampMm(width_mm, W_LIMITS) || DEFAULT_LABEL_SIZE.width_mm;
  const h = clampMm(height_mm, H_LIMITS) || DEFAULT_LABEL_SIZE.height_mm;
  const scale = h / DEFAULT_LABEL_SIZE.height_mm;
  const qrMm = clamp(Math.round(Math.min(w, h) * 0.55 * 10) / 10, [14, 28]);
  // Базовые шрифты: адаптация под размер (исторические клипы — иначе
  // сломается вёрстка мелких этикеток), затем пользовательский масштаб.
  const fsRaw = clampMm(fontScale, FONT_SCALE_RANGE);
  const fs = (fsRaw === undefined ? DEFAULT_FONT_SCALE : fsRaw) / 100;
  const nameBase = clamp(Math.round(14 * scale), [11, 22]);
  const textBase = clamp(Math.round(13 * scale), [10, 19]);
  const namePx = clamp(Math.round(nameBase * fs), [8, 30]);
  const textPx = clamp(Math.round(textBase * fs), [8, 26]);
  const mm = (px) => Math.round((px / PX_PER_MM) * 10) / 10;
  return {
    width_mm: w,
    height_mm: h,
    font_scale: fsRaw === undefined ? DEFAULT_FONT_SCALE : fsRaw,
    qrMm,
    qrPx: Math.round(qrMm * PX_PER_MM),
    namePx,
    textPx,
    nameMm: mm(namePx),
    textMm: mm(textPx),
    cardPx: Math.max(Math.round(w * PX_PER_MM), 240),
  };
}

/** CSS-переменные листа (screen px + print mm) из layout. */
export function cssVars(layout) {
  return {
    '--label-w': `${layout.width_mm}mm`,
    '--label-h': `${layout.height_mm}mm`,
    '--label-qr': `${layout.qrMm}mm`,
    '--label-card-px': `${layout.cardPx}px`,
    '--label-name-mm': `${layout.nameMm}mm`,
    '--label-text-mm': `${layout.textMm}mm`,
  };
}
