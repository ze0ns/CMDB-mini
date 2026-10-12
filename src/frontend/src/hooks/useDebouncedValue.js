import { useEffect, useState } from 'react';

// Задержанное значение (P1-6): debounce 250 мс для поисковых полей — запросы
// уходят не на каждый введённый символ, а после паузы ввода.
export default function useDebouncedValue(value, delay = 250) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}