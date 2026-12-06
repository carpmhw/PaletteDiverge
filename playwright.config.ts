import { defineConfig } from '@playwright/test';

const deploymentURL = process.env.EXPLORER_BASE_URL;

export default defineConfig({
  testDir: './tests/e2e',
  use: { browserName: 'chromium', baseURL: deploymentURL || 'http://127.0.0.1:4173' },
  webServer: deploymentURL ? undefined : {
    command: 'node apps/explorer/node_modules/vite/bin/vite.js preview apps/explorer --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
  },
});
