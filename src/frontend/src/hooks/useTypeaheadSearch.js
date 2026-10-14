import { useCallback, useEffect, useRef } from 'react';

// R1-2: охраняемый typeahead-поиск (api({signal}) + seq-логика):
// — новый набор символов ОТМЕНЯЕТ предыдущий запрос (abort);
// — поздний ответ отменённого запроса не доходит до setState;
// — при unmount последний запрос снимается.
//
//   const run = useTypeaheadSearch();
//   const found = await run((signal) => api(`/api/x?q=${q}`, { signal }));
//   if (found === undefined) return; // поиск уже устарел
//
// Возвращает promise: результат fetcher или undefined, если запрос был
// отменён (заменён более новым). Ошибки сети — пробрасываются.
export default function useTypeaheadSearch() {
  const acRef = useRef(null);

  useEffect(
    () => () => {
      acRef.current?.abort();
    },
    [],
  );

  return useCallback(async (fetcher) => {
    acRef.current?.abort();
    const ac = new AbortController();
    acRef.current = ac;
    try {
      return await fetcher(ac.signal);
    } catch (e) {
      if (e?.name === 'AbortError') return undefined; // заменён новым поиском
      throw e;
    }
  }, []);
}
