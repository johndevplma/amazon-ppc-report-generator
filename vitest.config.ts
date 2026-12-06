import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = {
  '@': fileURLToPath(new URL('./src/client', import.meta.url)),
  '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
  // Tests always use the neutral branding, whether or not a local one exists.
  '@branding': fileURLToPath(new URL('./src/client/branding/default/index.ts', import.meta.url)),
};

export default defineConfig({
  test: {
    projects: [
      {
        // Pure logic shared by browser and worker: parsers, metric math, report model.
        resolve: { alias },
        test: {
          name: 'unit',
          environment: 'node',
          include: ['test/shared/**/*.test.ts', 'test/client/**/*.test.{ts,tsx}', 'test/scripts/**/*.test.ts'],
        },
      },
      {
        // API tests run inside workerd with a fresh local D1 per test file.
        resolve: { alias },
        plugins: [
          cloudflareTest(async () => ({
            wrangler: { configPath: './wrangler.jsonc' },
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url))),
                SESSION_SECRET: 'test-secret-0123456789abcdef0123456789',
                GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
                GOOGLE_CLIENT_SECRET: 'test-client-secret',
                // Override anything in the developer's .dev.vars (real sheet URL/secret, service-account key): tests
                // must never depend on local secrets or reach the real sheet. Tests that need these set them per test.
                SHEET_WEBAPP_URL: '',
                SHEET_WEBAPP_SECRET: '',
                GOOGLE_SERVICE_ACCOUNT_JSON: '',
                SHEET_ID: '',
              },
            },
          })),
        ],
        test: {
          name: 'worker',
          include: ['test/worker/**/*.test.ts'],
          setupFiles: ['test/worker/apply-migrations.ts'],
        },
      },
    ],
  },
});
