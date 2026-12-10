// Standalone Accounts app (/accounts/) tests — this is the app accountants
// actually use day to day (confirmed with the user), distinct from the
// merged admin app's Accounts tab covered by accounts.spec.js. Needs the
// same admin test login as auth.spec.js.
const { test, expect } = require('@playwright/test');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASSWORD = process.env.TEST_ADMIN_PASSWORD;

test.describe('standalone Accounts app', () => {
  test.skip(!EMAIL || !PASSWORD, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — see tests/README.md');

  test.beforeEach(async ({ page }) => {
    await page.goto('/accounts/');
    await page.fill('#acc-email', EMAIL);
    await page.fill('#acc-password', PASSWORD);
    await page.click('.auth-wrap .btn-primary');
    await expect(page.locator('#acc-wrap')).toHaveClass(/active/, { timeout: 15000 });
  });

  test('Customer retention search filters the chase table with no console errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.click('#vt-retention');
    await expect(page.locator('#view-retention')).toBeVisible();
    await expect(page.locator('#retention-body')).not.toContainText('Loading…', { timeout: 15000 });

    await page.fill('#ret-search', 'zzz-no-such-customer-zzz');
    await expect(page.locator('#retention-body')).toContainText('No customer matches that search.');

    await page.fill('#ret-search', '');
    await expect(page.locator('#retention-body')).not.toContainText('No customer matches that search.');

    expect(errors, `console/page errors:\n${errors.join('\n')}`).toEqual([]);
  });

  test('Weekly forecast tab loads with no console errors', async ({ page }) => {
    const errors = [];
    // Failed requests BY URL rather than as a count - see the long note on
    // the same change in accounts.spec.js. In short: counting generic
    // console lines against a tally of expected 404s breaks the moment a
    // table gets created, gives cover to real failures until then, and fails
    // on any transient hiccup. weekly_forecast_snapshots is the table this
    // used to tally, and it now EXISTS (15 rows, measured 10 Dec 2026).
    const failed = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('response', (res) => {
      if (res.status() >= 400) failed.push(res.status() + ' ' + res.url());
    });

    await page.click('#vt-forecast');
    await expect(page.locator('#view-forecast')).toBeVisible();
    // Week-start date picker should have auto-filled a default date, and
    // it must land on a real Monday — this used to silently drift to the
    // wrong week for anyone in a positive-UTC-offset timezone (e.g.
    // Harare) because the date helper used toISOString(), which converts
    // to UTC first. Checked via noon-UTC so this assertion itself can't
    // be thrown off by any timezone.
    await expect(page.locator('#fc-week-start')).not.toHaveValue('', { timeout: 15000 });
    const weekStartValue = await page.locator('#fc-week-start').inputValue();
    const weekday = new Date(weekStartValue + 'T12:00:00Z').getUTCDay();
    expect(weekday, `#fc-week-start (${weekStartValue}) should be a Monday`).toBe(1);
    await expect(page.locator('#fc-deliveries-body')).not.toContainText('Loading…', { timeout: 15000 });
    await expect(page.locator('#fc-fuel-body')).not.toContainText('Loading…');
    await expect(page.locator('#fc-cash-confirmed-body')).not.toContainText('Loading…');
    await expect(page.locator('#fc-cash-predicted-body')).not.toContainText('Loading…');
    // Forecast-vs-actual chart: resolves to either the empty state (no
    // history yet) or a rendered SVG once at least one week is saved —
    // not asserting which, since that depends on whether the
    // weekly_forecast_snapshots migration has been run and how many
    // weeks have accumulated.
    await expect(page.locator('#fc-history-chart')).not.toContainText('Loading…', { timeout: 15000 });
    // "This month so far" roll-up: same underlying data, resolves at the
    // same time as the chart above.
    await expect(page.locator('#fc-month-body')).not.toContainText('Loading…', { timeout: 15000 });

    // Nothing on this screen is allowed to fail to load. This app does not
    // touch delivery_plan (that is the admin shell), and
    // weekly_forecast_snapshots now exists, so the honest expectation here
    // is simply: no failed requests at all. If one appears, the message
    // names the URL instead of reporting that a count went up by one.
    expect(failed, `requests that failed:\n${failed.join('\n')}`).toEqual([]);

    // The bare "Failed to load resource" line carries no URL, so it adds
    // nothing the list above has not already said precisely.
    const otherErrors = errors.filter(e => !e.includes('Failed to load resource'));
    expect(otherErrors, `console/page errors:\n${otherErrors.join('\n')}`).toEqual([]);
  });
});
