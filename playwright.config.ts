import { defineConfig } from '@playwright/test'

const port = Number(process.env.BWL_TEST_PORT || 4197)
const baseURL = 'http://127.0.0.1:' + port
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: process.env.BWL_CHANNEL ? 1 : 2,
  timeout: 35000,
  expect: { timeout: 6500 },
  use: { baseURL, viewport: { width: 1366, height: 820 }, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', channel: process.env.BWL_CHANNEL || undefined } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npm run build && node scripts/serve.mjs',
    env: { BWL_PORT: String(port) },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 90000,
  },
})
