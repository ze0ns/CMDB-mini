import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Прокси /api на backend.
// В контейнере сборка статичная (nginx.conf), прокси делает nginx.
// Для локального `npm run dev` задай VITE_PROXY_TARGET (напр. http://localhost:8010).
export default defineConfig({
  plugins: [react()],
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
});
