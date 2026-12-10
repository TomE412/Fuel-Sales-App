// Logistics section tests (Phase 3 port) — needs the same admin test login
// as auth.spec.js/accounts.spec.js. Skips itself if credentials aren't set.
const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASSWORD = process.env.TEST_ADMIN_PASSWORD;

test.describe('admin app — Logistics section', () => {
  test.skip(!EMAIL || !PASSWORD, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — see tests/README.md');

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/');
    await page.fill('#auth-email', EMAIL);
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-btn');
    await expect(page.locator('#admin-shell')).toHaveClass(/active/, { timeout: 15000 });
    await page.locator('.admin-tab', { hasText: 'Logistics' }).click();
    await expect(page.locator('#sec-logistics')).toHaveClass(/active/);
  });

  test('dash (today) loads with no console errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    // #log-today-list and #ripe-list do not exist in this app and never did -
    // they are ops ids that came along with the ported code, so this test was
    // waiting on two elements that were never going to appear. The Dash page
    // is really three things: the To plan strip, the Ripe to pair strip, and
    // the truck lanes. #lanes is the one that starts out saying "Loading…",
    // so it is the one that proves renderPlan() actually ran.
    await expect(page.locator('#lanes')).not.toContainText('Loading…', { timeout: 15000 });
    await expect(page.locator('#tr-list')).not.toBeEmpty({ timeout: 15000 });

    expect(realErrors(errors), `console/page errors:\n${realErrors(errors).join('\n')}`).toEqual([]);
  });

  test('the sub-tabs are present and switch pages', async ({ page }) => {
    // Drivers was added after this was written, which is why a hard count of
    // 5 failed. Naming them in order catches a tab going missing AND a tab
    // quietly appearing, which a bare count never did.
    const tabs = page.locator('#sec-logistics .mtab');
    await expect(tabs).toHaveText(
      [/Dash/, /Routes/, /Map/, /Book/, /Settings/, /Drivers/]);

    await page.click('#sec-logistics .mtab:has-text("Routes")');
    await expect(page.locator('#p-routes')).toHaveClass(/active/);

    await page.click('#sec-logistics .mtab:has-text("Book")');
    await expect(page.locator('#p-book')).toHaveClass(/active/);
    await expect(page.locator('#bk-body')).not.toContainText('Loading…', { timeout: 15000 });

    await page.click('#sec-logistics .mtab:has-text("Settings")');
    await expect(page.locator('#p-set')).toHaveClass(/active/);
  });

  test('map initializes with no console errors and shows layer toggles', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.click('#sec-logistics .mtab:has-text("Map")');
    await expect(page.locator('#p-map')).toHaveClass(/active/);
    // Leaflet stamps its own class onto the map container once initialized.
    await expect(page.locator('#map.leaflet-container')).toBeVisible({ timeout: 10000 });
    // The layer toggles render into #legend: 5 status + farmer + mine
    // prospects, and since the fleet-map work an Orders layer as well, which
    // is why the old hard count of 7 failed. Named rather than counted, so a
    // layer disappearing is a failure and not just a different number.
    await expect(page.locator('#legend .lg')).toHaveText([
      /Gone quiet/, /Overdue/, /Due now/, /Due soon/, /Not yet/,
      /Farmer prospects/, /Mine prospects/, /Orders/,
    ]);

    expect(realErrors(errors), `console/page errors:\n${realErrors(errors).join('\n')}`).toEqual([]);
  });

  test('switching away from and back to an already-open Map tab does not error', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.click('#sec-logistics .mtab:has-text("Map")');
    await expect(page.locator('#map.leaflet-container')).toBeVisible({ timeout: 10000 });

    // Leave Logistics entirely (outer admin shell switch), then come back —
    // this is the scenario that needed the extra invalidateSize() hook,
    // since the standalone ops app never had an outer tab to hide behind.
    await page.locator('.admin-tab', { hasText: 'Overview' }).click();
    await expect(page.locator('#sec-overview')).toHaveClass(/active/);
    await page.locator('.admin-tab', { hasText: 'Logistics' }).click();
    await expect(page.locator('#sec-logistics')).toHaveClass(/active/);
    await expect(page.locator('#p-map')).toHaveClass(/active/);

    expect(realErrors(errors), `console/page errors:\n${realErrors(errors).join('\n')}`).toEqual([]);
  });
});
