import { useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

// Синхронизирует состояние фильтров/пагинации с query-строкой URL,
// чтобы «назад» из карточки сохранял фильтр и страницу.
//
//   const [state, setState] = useQueryState({ q: '', status: undefined, page: 1, page_size: 20 });
//   setState({ q: 'web', page: 1 });   // page сбрасываем на 1 при смене фильтра
//
// R1-3 (§11.1): типы значений по умолчанию — number («20» → 20), boolean
// (?flag=1 ↔ true, параметр отсутствует ↔ false), string[] (CSV: ?types=a,b),
// string. Единственный источник URL-состояния для всех реестров.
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
      } else if (typeof def === 'boolean') {
        out[name] = raw === '1' || raw === 'true';
      } else if (Array.isArray(def)) {
        out[name] = raw ? raw.split(',').filter(Boolean) : [];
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
        () => {
          // Берём строку запроса из фактического URL, а не из prev-аргумента:
          // React Router передаёт prev из внутреннего состояния, которое может
          // отставать от history на один рендер. Два setSt подряд (снял ✕ ->
          // клик «Все» в сегменте) на старом prev «оживляли» удалённый фильтр.
          const next = new URLSearchParams(window.location.search);
          for (const [name, value] of Object.entries(patch)) {
            if (value === undefined || value === null || value === '') {
              next.delete(name);
            } else if (typeof value === 'boolean') {
              // false — «выключено», не загромождаем URL
              if (value) next.set(name, '1');
              else next.delete(name);
            } else if (Array.isArray(value)) {
              if (value.length) next.set(name, value.join(','));
              else next.delete(name);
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
