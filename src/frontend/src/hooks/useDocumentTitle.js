import { useEffect } from 'react';

const BASE = 'CMDB Portal';

// Заголовок вкладки браузера для текущей страницы.
export default function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} — ${BASE}` : BASE;
  }, [title]);
}
