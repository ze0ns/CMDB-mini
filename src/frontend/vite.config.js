import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Прокси /api на backend.
// В контейнере сборка статичная (nginx.conf), прокси делает nginx.
// Для локального `npm run dev` задай VITE_PROXY_TARGET (напр. http://localhost:8010).
export default defineConfig({
  plugins: [react()],
  build: {
    // P1-2: чанки маршрутов формирует сам Rollup (без ручного дробления —
    // оно ломало инициализацию циклами). R3-5 добавил ОДИН ручной boundary:
    // react/роутер в стабильный vendor-чанк (не меняется между деплоями →
    // годовой immutable-кэш, см. nginx R3-1).
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (
            /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)
          )
            return 'vendor-react';
          return undefined; // остальное — за Rollup (antd сам разойдётся по чанкам)
        },
      },
    },
    // R3-5: «честный» лимит — дефолтные 500 КБ, завышать нечем: входной
    // чанк после разделения меньше, а vendor-чанки превышают осознанно.
    chunkSizeWarningLimit: 500,
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:8010',
        changeOrigin: true,
      },
    },
  },
  // Локальная проверка собранной статики (npm run build && npx vite preview)
  // с тем же прокси /api — чтобы гонять ui_smoke без пересборки docker-образа.
  preview: {
    host: '0.0.0.0',
    port: 3000,
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:8010',
        changeOrigin: true,
      },
    },
  },
  // Unit-тесты (vitest, R1-1/R1-2). jsdom нужен: window/localStorage для api.js
  // и DOM для прогона useAsyncList через react-dom.
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
  },
});
