import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.js',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    serviceWorkers: 'block',
    launchOptions: { args: ['--proxy-server=http://127.0.0.1:9'] },
  },
});
