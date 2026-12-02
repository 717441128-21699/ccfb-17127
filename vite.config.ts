import { defineConfig } from 'vite';

// 冬捕多机位对齐工作台
export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5180,
    fs: { strict: false },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  worker: {
    format: 'es',
  },
});
