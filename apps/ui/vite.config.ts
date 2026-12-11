import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * The standalone prototype renders the exact same panel the DSH bundle
 * registers, from `packages/dsh-bundle/client.js`, against a mock API.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    fs: { allow: [path.resolve(__dirname, '../..')] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
