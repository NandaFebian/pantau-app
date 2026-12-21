import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// Dev: `npm run dev` di folder web/ (port 5173) + `npm start` di root (port 3002).
// Request /api dan /thumbnails di-proxy ke backend Express.
const BACKEND = process.env.BACKEND_URL || 'http://localhost:3002';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true, ws: true }, // ws: Live View go2rtc (/api/live/ws)
      '/thumbnails': { target: BACKEND, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 800,
  },
});
