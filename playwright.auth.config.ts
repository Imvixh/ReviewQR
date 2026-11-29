import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'auth-signup-login.spec.ts',
  timeout: 60000,
  use: {
    baseURL: 'http://localhost:3000',
    headless: true,
    ...devices['Desktop Chrome'],
    channel: 'chrome',
  },
  workers: 1,
});
