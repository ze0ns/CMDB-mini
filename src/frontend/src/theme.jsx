import { createContext, useContext } from 'react';

// R4-3: тема (светлая/тёмная) — состояние в App.jsx (ConfigProvider рядом),
// переключатель в шапке (AppLayout) берёт контекст отсюда.
export const ThemeContext = createContext({ mode: 'light', toggle: () => {} });

export const useTheme = () => useContext(ThemeContext);
