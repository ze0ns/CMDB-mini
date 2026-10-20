import { useEffect } from 'react';

// P1: предупреждение при закрытии/перезагрузке вкладки с несохранённой
// формой настроек. Полноценный SPA-блокер (useBlocker) требует миграции
// роутера на data router — вне объёма; индикатор «не сохранено» в карточке
// закрывает навигацию внутри приложения.
export default function useLeaveGuard(active) {
  useEffect(() => {
    if (!active) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [active]);
}
