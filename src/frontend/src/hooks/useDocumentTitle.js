import { useEffect } from 'react';

const BASE = 'CMDB Портал'; // R3-6: русская база заголовка

// Заголовок вкладки браузера для текущей страницы.
export default function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} — ${BASE}` : BASE;
  }, [title]);
}
