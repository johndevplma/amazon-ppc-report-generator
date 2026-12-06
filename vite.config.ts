import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Real agency branding when src/client/branding/local/ exists (gitignored), else the neutral default.
const local = fileURLToPath(new URL('./src/client/branding/local/index.ts', import.meta.url));
const branding = existsSync(local) ? local : fileURLToPath(new URL('./src/client/branding/default/index.ts', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src/client', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      '@branding': branding,
    },
  },
  server: { port: 5173, strictPort: true },
});
