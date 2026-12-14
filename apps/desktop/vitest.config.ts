import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The renderer's `@/` alias (electron.vite.config.ts), so its modules can be tested where they import each other.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url)) } },
});
