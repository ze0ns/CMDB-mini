// Экспорт списков в CSV (P2-4) — из текущих строк, без обращения к серверу.
// Разделитель «;» + BOM: так файл корректно открывается в русской версии
// Excel (запятая в Excel RU трактуется как десятичный разделитель).
const SEP = ';';

function escapeCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Поле с кавычками/разделителем/переносами оборачиваем в кавычки, «"» дублируем.
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// exportCsv(filename, headers[], rows[][]) — заголовки и строки массивов
// строк/чисел. Файл скачивается через data:-URL с <a download>.
export function exportCsv(filename, headers, rows) {
  const lines = [
    headers.map(escapeCell).join(SEP),
    ...rows.map((row) => row.map(escapeCell).join(SEP)),
  ];
  const content = '\uFEFF' + lines.join('\r\n');
  const url = 'data:text/csv;charset=utf-8,' + encodeURIComponent(content);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  // Даём браузеру начать скачивание, затем убираем временный элемент.
  setTimeout(() => a.remove(), 1000);
}

// Имя файла: cmdb_ci_20261012_1530.csv
export function csvFilename(prefix) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
}