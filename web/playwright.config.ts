import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'on-first-retry',
    serviceWorkers: 'allow',
  },
  projects: [
    {
      name: 'desktop-chromium',
      grepInvert: /@mobile-review/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile-iphone',
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    ...[
      { device: 'iPhone 13', width: 390, height: 844 },
      { device: 'iPhone 13', width: 320, height: 568 },
      { device: 'iPad Mini', width: 768, height: 1024 },
      { device: 'Desktop Safari', width: 1280, height: 800 },
    ].map(({ device, width, height }) => ({
      name: `webkit-${device.split(' ')[0]!.toLowerCase()}-${width}x${height}`,
      grep: width < 1024 ? /@date-layout|@room-layout|@mobile-review/ : /@date-layout|@room-layout/,
      use: {
        ...devices[device],
        browserName: 'webkit' as const,
        viewport: { width, height },
        screen: { width, height },
      },
    })),
  ],
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
