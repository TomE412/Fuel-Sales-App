// The sales tracker has to fit on the screen it is read on.
//
// This exists because adding the Order column pushed the Invoice no. box off
// the right-hand edge: the column was still there, still typeable, but you
// had to scroll sideways to find it and the box itself was cut in half. The
// table is inside a .scroll-x, so nothing LOOKED broken - it just quietly
// stopped fitting. A column added later would do the same thing again.
const { test, expect } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

// Real laptop widths, not a made-up number. 1366 is the commonest Windows
// laptop screen there is; 1920 is the office monitor.
const WIDTHS = [1920, 1600, 1366];

const MEASURE = `(() => {
  const t = document.querySelector('table.tbl.trk');
  if (!t) return { missing: true };
  const box = t.closest('.scroll-x');
  const heads = [...t.querySelectorAll('thead th')].map(h => h.textContent.replace(/[\\u25B2\\u25BC]/g,'').trim());
  const last = t.querySelector('tbody tr:first-child td:last-child');
  return {
    table: Math.round(t.scrollWidth),
    box:   Math.round(box.clientWidth),
    over:  Math.round(t.scrollWidth - box.clientWidth),
    rows:  t.querySelectorAll('tbody tr').length,
    heads: heads,
    lastRight: last ? Math.round(last.getBoundingClientRect().right) : null,
    boxRight:  Math.round(box.getBoundingClientRect().right)
  };
})()`;


test('the admin tracker fits on screen too', async ({ page }) => {
  await page.goto('/admin/');
  await page.fill('#auth-email', E);
  await page.fill('#auth-password', P);
  await page.click('#auth-btn');
  // 30s, not 15: every section loads at once behind the shell, so the
  // forecast's own reads alone can take ~2.4s - see accounts.spec.js.
  await expect(page.locator('#admin-shell')).toHaveClass(/active/, { timeout: 30000 });
  await page.locator('.admin-tab', { hasText: 'Accounts' }).click();
  await expect(page.locator('#sec-accounts')).toHaveClass(/active/);
  await page.waitForTimeout(12000);

  for (const w of WIDTHS){
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(400);
    const m = await page.evaluate(MEASURE);
    console.log(w + 'px  ' + JSON.stringify(m));
    expect(m.missing, w + 'px: no tracker table found').toBeFalsy();
    expect(m.rows, w + 'px: no rows to measure').toBeGreaterThan(0);
    expect(m.over, w + 'px: the tracker is ' + m.over + 'px wider than its box, '
      + 'so the right-hand columns are cut off').toBeLessThanOrEqual(0);
  }
});

test('the accounts tracker fits on screen, Invoice no. included', async ({ page }) => {
  await page.goto('/accounts/');
  await page.waitForSelector('#acc-email', { timeout: 20000 });
  await page.fill('#acc-email', E);
  await page.fill('#acc-password', P);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(12000);

  for (const w of WIDTHS){
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(400);
    const m = await page.evaluate(MEASURE);
    console.log(w + 'px  ' + JSON.stringify(m));
    expect(m.missing, w + 'px: no tracker table found').toBeFalsy();
    expect(m.rows, w + 'px: no rows to measure').toBeGreaterThan(0);
    // The last column is Invoiced in accounts; it must end inside the box.
    expect(m.over, w + 'px: the tracker is ' + m.over + 'px wider than its box, '
      + 'so the right-hand columns are cut off').toBeLessThanOrEqual(0);
  }
});
