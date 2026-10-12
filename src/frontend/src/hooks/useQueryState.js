import { useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

// Синхронизирует состояние фильтров/пагинации с query-строкой URL,
// чтобы «назад» из карточки сохранял фильтр и страницу.
//
//   const [state, setState] = useQueryState({ q: '', status: undefined, page: 1, page_size: 20 });
//   setState({ q: 'web', page: 1 });   // page сбрасываем на 1 при смене фильтра
export default function useQueryState(defaults) {
  const [searchParams, setSearchParams] = useSearchParams();
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;

  const key = searchParams.toString();

  const state = useMemo(() => {
    const defs = defaultsRef.current || {};
    const out = {};
    for (const [name, def] of Object.entries(defs)) {
      const raw = searchParams.get(name);
      if (raw === null) {
        out[name] = def;
      } else if (typeof def === 'number') {
        const num = Number(raw);
        out[name] = Number.isFinite(num) ? num : def;
      } else {
        out[name] = raw;
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const setState = useCallback(
    (patch, { replace = false } = {}) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [name, value] of Object.entries(patch)) {
            if (value === undefined || value === null || value === '') {
              next.delete(name);
            } else {
              next.set(name, String(value));
            }
          }
          return next;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  return [state, setState];
}
