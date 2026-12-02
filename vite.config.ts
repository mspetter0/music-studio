import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * `GITHUB_PAGES=1` builds for https://mspetter0.github.io/music-studio/ (absolute base so the
 * AudioWorklet and hashed assets resolve under the repository sub-path).
 * The default relative base keeps `dist/` openable from any path, including the local
 * Playwright suites that serve `dist/` at the server root.
 */
export default defineConfig({
  base: process.env.GITHUB_PAGES ? '/music-studio/' : './',
  plugins: [react()],
  server: { port: 5173, strictPort: false },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
