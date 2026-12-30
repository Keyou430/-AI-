import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  root: __dirname, base: './', plugins: [react()],
  build: { outDir: 'dist', modulePreload: false },
  preview: { host: '127.0.0.1', port: 5184, strictPort: true },
});
