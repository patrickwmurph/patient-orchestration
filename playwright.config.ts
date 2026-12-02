import { defineConfig } from '@playwright/test';
import path from 'node:path';

/**
 * Minimal browser tests. Uses an isolated database (var/e2e.db), reset by the webServer command
 * before the server starts.
 * Browser: installed Google Chrome (channel "chrome"); Playwright's bundled Chromium is not
 * available for macOS 13. Override with PW_CHANNEL=chromium where supported.
 */
const E2E_DB = path.join(__dirname, 'var', 'e2e.db');
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  use: { baseURL: 'http://localhost:3200', channel: process.env.PW_CHANNEL ?? 'chrome', headless: true },
  webServer: {
    command: 'npx tsx tests/e2e/global-setup.ts && npx next build && npx next start -p 3200',
    url: 'http://localhost:3200/incoming',
    reuseExistingServer: false,
    timeout: 240_000,
    env: { NORTHPOINT_DB: E2E_DB, NEXT_DIST_DIR: '.next' },
  },
});
