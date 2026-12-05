import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:9333',
      '/baguette-proxy': {
        target: 'http://127.0.0.1:9333',
        ws: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:9333',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    minify: 'esbuild',
  },
});
