import { Fragment } from 'react';

// Подсветка первого совпадения поискового запроса (P1-6) — без регулярок
// и без рекурсии: ищем регистронезависимо, оборачиваем в <mark>.
export function highlight(text, q) {
  if (text == null || text === '') return '—';
  const s = String(text);
  if (!q) return s;
  const idx = s.toLowerCase().indexOf(String(q).toLowerCase());
  if (idx === -1) return s;
  return (
    <Fragment>
      {s.slice(0, idx)}
      <mark className="search-hit">{s.slice(idx, idx + q.length)}</mark>
      {s.slice(idx + q.length)}
    </Fragment>
  );
}