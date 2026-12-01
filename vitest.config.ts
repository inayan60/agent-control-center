import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({
  resolve: { alias: { '@': path.resolve('src') } },
  test: { setupFiles: ['tests/setup.ts'], environment: 'node', include: ['tests/**/*.test.ts'], maxWorkers: 1 },
});
