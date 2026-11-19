import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/ui/',
  server: {
    port: 3000,
    proxy: {
      // Все запросы к K8s API идут через kubectl proxy (порт 8001)
      '/apis': {
        target: 'http://localhost:8001',
        changeOrigin: true,
      },
      // Запросы к опубликованным моделям идут через Gateway (порт 8080)
      '/gateway': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/gateway/, ''),
      },
    },
  },
});
