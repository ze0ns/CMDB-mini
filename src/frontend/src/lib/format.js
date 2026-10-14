// Единая точка форматов дат (UI_IMPROVEMENT_PLAN §11.1, внедрение R0-2;
// полный перенос всех вызовов .format() — этап R4-5).
//
// Правило: в UI показываем DD.MM.YYYY[ HH:mm], в URL и на сервер — только ISO.
// Дата в URL обязана быть ISO: бэкенд парсит `date` строго по ISO (FastAPI),
// а «01.10.2026» давал 422 на любой диапазон (находка D2).
import dayjs from 'dayjs';

export const ISO_DATE = 'YYYY-MM-DD';

export const fmtDate = (v) => (v ? dayjs(v).format('DD.MM.YYYY') : '—');
export const fmtDateTime = (v) => (v ? dayjs(v).format('DD.MM.YYYY HH:mm') : '—');
export const fmtDateTimeSec = (v) => (v ? dayjs(v).format('DD.MM.YYYY HH:mm:ss') : '—');
export const fmtTime = (v) => (v ? dayjs(v).format('HH:mm:ss') : '');
// штамп QR (IdentityQr): DD.MM.YYYY HH:mm:ss
export const fmtStamp = (v) => dayjs(v).format('DD.MM.YYYY HH:mm:ss');

// dayjs -> 'YYYY-MM-DD' для query-параметров; undefined — чтобы удалить параметр.
export const toISODate = (d) => (d ? dayjs(d).format(ISO_DATE) : undefined);
// dayjs -> ISO datetime с исходным смещением ('...T00:00:00+03:00') — сервер
// сохраняет верный инстант; для КАЛЕНДАРНЫХ дат используй toISODate (R2-7).
export const toISODateTime = (d) => (d ? d.format('YYYY-MM-DDTHH:mm:ssZ') : null);

// Строка из URL: оставляем только корректный ISO-формат, иначе пусто.
export const isoOrEmpty = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : '');

// ISO-строка -> dayjs (для value у DatePicker); пусто/мусор -> null.
export const parseISODate = (s) => (isoOrEmpty(s) ? dayjs(s, ISO_DATE) : null);
