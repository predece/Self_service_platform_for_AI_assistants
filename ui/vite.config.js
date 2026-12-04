import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/ui/',
  test: { environment: 'jsdom', restoreMocks: true },
  server: {
    host: '127.0.0.1',
    port: 3000,
    strictPort: true,
    proxy: {
      '/apis': {
        target: 'http://127.0.0.1:8001',
        changeOrigin: true,
      },
      '/gateway': {
        target: 'http://127.0.0.1:18081',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/gateway/, ''),
      },
    },
  },
});
