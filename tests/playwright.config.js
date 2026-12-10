// @ts-check
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  fullyParallel: true,
  // Capped at 2 — 4 parallel Chromium instances all signing into the same
  // Supabase test account at once overwhelmed this machine badly enough
  // that unrelated tests timed out waiting on clicks that would otherwise
  // resolve in ~4s (confirmed: same 17 tests passed cleanly in 1.3 min
  // serially). If flakiness reappears, drop to `npx playwright test
  // --workers=1` rather than raising this back up.
  workers: 2,
  // Playwright allows 30s per test by default. That is too tight here: these
  // tests sign in to a real Supabase project and wait on real queries, and
  // several legitimately take 10-20s on their own. Under two workers, with
  // anything else running on the machine, they tip past 30s and fail as a
  // bare "Test timeout of 30000ms exceeded" with nothing actually wrong.
  // Seen on 10 Dec 2026: two different accounts tests timed out on one full
  // run, a different spec timed out on the run before, and every one of them
  // passed on its own a minute later.
  //
  // Raised rather than dropping to a single worker, which would push the full
  // suite past 25 minutes. If timeouts come back anyway, the machine is the
  // problem, not this number — run `npx playwright test --workers=1`.
  timeout: 60000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Real users are in Harare (UTC+2, no DST). Testing in the runner's
    // default timezone (often UTC) missed a real bug: a date helper used
    // toISOString(), which converts to UTC first and silently shifts the
    // date back a day for any positive-UTC-offset timezone — invisible in
    // UTC, guaranteed to reproduce here.
    timezoneId: 'Africa/Harare',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'node static-server.js',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 10000,
  },
});
