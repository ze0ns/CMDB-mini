// R4-1: «кликам по строке/заголовку» — клавиатурная доступность.
// Элемент без href не доступен с клавиатуры сам по себе; эти props дают
// фокус (tabIndex), семантику (role) и активацию Enter/Пробелом.
export function activatable(onActivate, ariaLabel, role = 'button') {
  return {
    role,
    tabIndex: 0,
    'aria-label': ariaLabel,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault(); // Пробел не должен скроллить страницу
        onActivate(e);
      }
    },
  };
}

// prefers-reduced-motion (R4-6): отключаем анимации раскладки/фита.
export function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false; // jsdom без matchMedia-реализации — считаем «не reduced»
  }
}
