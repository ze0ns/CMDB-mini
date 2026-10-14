// Экспорт списков в CSV (P2-4 → R2-4).
// Разделитель «;» + BOM: так файл корректно открывается в русской версии
// Excel (запятая в Excel RU трактуется как десятичный разделитель).
//
// R2-4: экспорт реестров идёт через СЕРВЕРНЫЙ эндпоинт (downloadCsv) —
// файл = полный отфильтрованный набор в видимом порядке, без клиентского
// cap. Экспортированный поток скачивается как Blob (data:-URL ограниченного
// размера больше не используется).
import { getToken } from '../api';

const SEP = ';';

function escapeCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // OWASP CSV-injection: leading = + - @ нейтрализуется апострофом.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  // Поле с кавычками/разделителем/переносами оборачиваем в кавычки, «"» дублируем.
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

async function saveCsv(data, filename) {
  // Blob-URL, где он есть (браузер); в jsdom/smoke createObjectURL нет —
  // фолбэк на data-URL. Типизация намеренно слабая: data — Blob|string.
  const useObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  let url;
  let revoke = false;
  if (useObjectUrl) {
    const blob = typeof data === 'string' ? new Blob([data], { type: 'text/csv;charset=utf-8' }) : data;
    url = URL.createObjectURL(blob);
    revoke = true;
  } else {
    const text = typeof data === 'string' ? data : await data.text();
    url = 'data:text/csv;charset=utf-8,' + encodeURIComponent(text);
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  // Даём браузеру начать скачивание, затем убираем элемент и освобождаем URL.
  setTimeout(() => {
    a.remove();
    if (revoke) URL.revokeObjectURL(url);
  }, 1000);
}

// exportCsv(filename, headers[], rows[][]) — клиентская выгрузка готовых
// строк (ad-hoc случаи; реестры используют downloadCsv).
export function exportCsv(filename, headers, rows) {
  const lines = [
    headers.map(escapeCell).join(SEP),
    ...rows.map((row) => row.map(escapeCell).join(SEP)),
  ];
  return saveCsv('\uFEFF' + lines.join('\r\n'), filename);
}

// downloadCsv(path, params, prefix) — серверный CSV-экспорт (R2-4).
// Наследует фильтры И сортировку реестра: параметры те же, что у списка.
export async function downloadCsv(path, params = {}, prefix = 'cmdb_export') {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const qs = sp.toString();
  const headers = {};
  const token = getToken ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await window.fetch(`${path}${qs ? `?${qs}` : ''}`, { headers });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.detail || '';
    } catch {
      /* не-json тело */
    }
    throw new Error(detail || `Не удалось выгрузить CSV (${res.status})`);
  }
  await saveCsv(await res.blob(), csvFilename(prefix));
}

// Имя файла: cmdb_ci_20261012_1530.csv
export function csvFilename(prefix) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
}
