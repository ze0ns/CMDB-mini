import { Select } from 'antd';
import { useMemo, useState } from 'react';
import { api } from '../api';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';

// §11.1 (R2-2): пикер с СЕРВЕРНЫМ поиском вместо выгрузки page_size=200/500.
// Внутри: useDebouncedValue + useAsyncList — новый набор символов отменяет
// предыдущий запрос, поздние ответы отбрасываются (R2-3 в одном месте).
//
//   <SearchSelect url="/api/ci" label={(r) => r.name} valueKey="id"
//                 extraParams={{ page_size: 20 }} excludeValues={[42]} />
//
// Пустой запрос отдаёт первую страницу (top-N, не «весь справочник»).
export default function SearchSelect({
  url,
  qParam = 'q',
  label = (r) => String(r.name ?? r.id),
  valueKey = 'id',
  minChars = 0,
  debounceMs = 300,
  pageSize = 20,
  extraParams = undefined,
  value,
  onChange,
  placeholder,
  allowClear = true,
  disabled = false,
  style,
  excludeValues = undefined,
  pinned = undefined,
  'aria-label': ariaLabel,
}) {
  const [query, setQuery] = useState('');
  const qDeb = useDebouncedValue(query, debounceMs);
  const extraKey = JSON.stringify(extraParams ?? {});
  const trimQ = (qDeb || '').trim();

  const { data, loading } = useAsyncList(
    (signal) => {
      // слишком короткий запрос при minChars>0 — не грузим «по умолчанию»
      if (trimQ && trimQ.length < minChars) return Promise.resolve({ items: [] });
      const params = new URLSearchParams({ page: '1', page_size: String(pageSize) });
      if (trimQ) params.set(qParam, trimQ);
      if (extraParams) {
        for (const [k, v] of Object.entries(extraParams)) {
          if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
        }
      }
      return api(`${url}?${params}`, { signal });
    },
    [url, trimQ, extraKey, pageSize],
    { initial: { items: [] } },
  );

  const options = useMemo(() => {
    const items = data?.items ?? [];
    const excl = excludeValues ? new Set(excludeValues) : null;
    const opts = items
      .filter((r) => !excl || !excl.has(r[valueKey]))
      .map((r) => ({ value: r[valueKey], label: label(r) }));
    for (const p of pinned ?? []) {
      if (!opts.some((o) => o.value === p.value)) opts.unshift(p);
    }
    return opts;
    // label/excludeValues/pinned — функции/массивы из рендера, стабилизацию
    // обеспечивает вызывающий; в deps намеренно только data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <Select
      showSearch
      filterOption={false}
      onSearch={setQuery}
      loading={loading}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      allowClear={allowClear}
      disabled={disabled}
      style={style}
      options={options}
      notFoundContent={loading ? 'Поиск…' : 'Ничего не найдено'}
      aria-label={ariaLabel ?? placeholder ?? 'Поиск в справочнике'}
    />
  );
}
