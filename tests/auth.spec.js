// Authenticated tests — need a real Supabase login to exercise role-gated
// UI (nav tabs, section switching, live data rendering). Reads credentials
// from environment variables so nothing sensitive is ever committed to the
// repo. Skips itself entirely if they're not set, rather than failing —
// see tests/README.md for how to provide them.
const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASSWORD = process.env.TEST_ADMIN_PASSWORD;

test.describe('admin app — logged in as admin', () => {
  test.skip(!EMAIL || !PASSWORD, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set — see tests/README.md');

  test.beforeEach(async ({ page }) => {
    await page.goto('/admin/');
    await page.fill('#auth-email', EMAIL);
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-btn');
    await expect(page.locator('#admin-shell')).toHaveClass(/active/, { timeout: 15000 });
  });

  test('an admin sees the four role tabs, plus People only if they may manage users',
    async ({ page }) => {
      // Reports moved from its own top-level tab into a sub-tab inside
      // Accounts (alongside Weekly forecast) - see accounts.spec.js.
      //
      // There is no fixed number of tabs to assert. Four come from the role,
      // and People is gated on profiles.can_manage_users rather than on the
      // role - there are several administrators and only some of them are
      // user administrators. A hard count of 4 was right when it was written
      // and started failing the moment People shipped; a hard count of 5
      // would be just as wrong, because it would fail for an administrator
      // without the flag. So assert the RULE instead.
      const tabs = page.locator('.admin-tab');

      // The comment above warned that a hard count would be wrong, and then
      // hard-coded 5 anyway - which is exactly what broke when the Supply tab
      // shipped on 14 Dec 2026 (6 tabs, not 5). So derive the expectation
      // from the app's OWN section list instead of restating it here. A
      // seventh tab now needs no change to this test.
      //
      // `SECTIONS` and `canManageUsers` are top-level `let`/`const`, which
      // are NOT window properties - a bare name reaches them,
      // `window.canManageUsers` does not.
      const expected = await page.evaluate(() =>
        SECTIONS
          .filter(s => s.roles.includes(myRole) && (!s.flag || canManageUsers))
          .map(s => ({ key: s.key, label: s.label })));

      await expect(tabs).toHaveCount(expected.length);
      // The nav must be in the section list's own order, not just the same
      // set. A tab carries nothing but its label, so match on that.
      const onScreen = await tabs.allTextContents();
      expect(onScreen.map(t => t.trim())).toEqual(expected.map(s => s.label));

      // An administrator must always get these four, whatever else is added.
      const keys = expected.map(s => s.key);
      expect(keys).toEqual(expect.arrayContaining(
        ['overview', 'accounts', 'logistics', 'sales']));

      // People is gated on the flag, never on the role alone.
      const mayManage = await page.evaluate(() => canManageUsers);
      expect(keys.includes('people')).toBe(mayManage);
    });

  test('Overview section loads real data with no console errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });

    // fetchData()/loadDueSoon() are async — give them a moment, then confirm
    // the "Loading…" placeholder cleared (real data or an explicit empty
    // state, either is fine — stuck "Loading…" means the query never returned).
    await expect(page.locator('#due-list')).not.toContainText('Loading…', { timeout: 15000 });
    await expect(page.locator('#clock')).not.toHaveText('00:00:00');

    expect(realErrors(errors), `console/page errors:\n${realErrors(errors).join('\n')}`).toEqual([]);
  });

  test('clicking each visible tab switches the active section', async ({ page }) => {
    const tabs = page.locator('.admin-tab');
    const count = await tabs.count();
    for (let i = 0; i < count; i++) {
      await tabs.nth(i).click();
      const label = await tabs.nth(i).textContent();
      await expect(tabs.nth(i)).toHaveClass(/active/);
      // Exactly one section should be visible at a time.
      await expect(page.locator('.admin-section.active')).toHaveCount(1);
    }
  });

  test('sign out returns to the login screen', async ({ page }) => {
    await page.click('.signout');
    await expect(page.locator('#auth-wrap')).not.toHaveClass(/hidden/);
    await expect(page.locator('#admin-shell')).not.toHaveClass(/active/);
  });
});
