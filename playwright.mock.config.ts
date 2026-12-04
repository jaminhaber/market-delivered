import { defineConfig } from '@playwright/test';

const port = 4324;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'order-review.mock.ts',
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report/mock' }],
  ],
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: {
    command: `npm run dev -w @market/silverstreak -- --port ${port} --strictPort`,
    env: { SILVERSTREAK_UI_MOCK: '1' },
    url: `${baseURL}/order`,
  },
});
