import { useCallback, useEffect, useRef, useState } from 'react';

// Единственный способ грузить данные в страницу (UI-план §11.1, R1-2).
//
//   const { data, loading, error, reload } = useAsyncList(
//     (signal) => api(`/api/ci?${params}`, { signal }),
//     [page, pageSize, q],
//   );
//
// Гарантии:
// - abort: при смене deps/unmount предыдущий запрос отменяется (api({signal}));
// - seq-guard: поздний ответ предыдущего запроса не перезапишет новый
//   (даже если fetcher игнорирует signal);
// - setState после unmount невозможен (guard в cleanup);
// - отмена (AbortError) — не ошибка; таймаут/сеть — ошибка с русским текстом.
// Данные прошлой загрузки сохраняются до прихода новых (no «прыжка» таблиц).
export default function useAsyncList(fetcher, deps = [], { initial = null, onError } = {}) {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);
  const seqRef = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const seq = (seqRef.current += 1);
    const ac = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    fetcherRef
      .current(ac.signal)
      .then((d) => {
        if (!active || seq !== seqRef.current) return;
        setData(d);
      })
      .catch((e) => {
        if (!active || seq !== seqRef.current) return;
        if (e?.name === 'AbortError') return; // отменён новой загрузкой
        if (onErrorRef.current) onErrorRef.current(e);
        else setError(e.message);
      })
      .finally(() => {
        if (!active || seq !== seqRef.current) return;
        setLoading(false);
      });
    return () => {
      active = false;
      ac.abort();
    };
    // deps передаёт вызывающий; nonce — reload(). Слой считает это контрактом,
    // поэтому exhaustive-deps здесь отключён сознательно.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, reload };
}
