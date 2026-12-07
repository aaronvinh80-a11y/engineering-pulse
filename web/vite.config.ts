import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Bundle the shared Zod contract from its TypeScript source, as the server does in dev.
  resolve: { conditions: ['development', ...defaultClientConditions] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    // One bundle, most of it Recharts (about 220 kB gzipped); splitting buys little for one page.
    chunkSizeWarningLimit: 1000,
  },
  // In dev, the API runs separately (npm run dev) and Vite forwards /api and health checks to it.
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/healthz': 'http://127.0.0.1:3000',
      '/readyz': 'http://127.0.0.1:3000',
    },
  },
});
