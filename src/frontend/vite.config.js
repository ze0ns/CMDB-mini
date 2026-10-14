import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Прокси /api на backend.
// В контейнере сборка статичная (nginx.conf), прокси делает nginx.
// Для локального `npm run dev` задай VITE_PROXY_TARGET (напр. http://localhost:8010).
export default defineConfig({
  plugins: [react()],
  build: {
    // P1-2 (вариант без ручного дробления): чанки по динамическим импортам
    // маршрутов формирует сам Rollup — это исключает циклические ссылки между
    // чанками, которые ломают инициализацию при ручном manualChunks.
    chunkSizeWarningLimit: 800,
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
