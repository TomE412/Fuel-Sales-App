// The role gate added to the logistics map on 15 Dec 2026 must not have
// locked out the people it is FOR. An admin must still get the map and data.
const { test, expect } = require('@playwright/test');

test('an admin still gets into the logistics map, with its data', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();

  const dataCalls = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (!/supabase\.co\/rest\/v1\//.test(u)) return;
    let rows = null;
    try { const b = await res.json(); rows = Array.isArray(b) ? b.length : (b ? 1 : 0); }
    catch { rows = 'unreadable'; }
    dataCalls.push({ table: (u.split('/rest/v1/')[1]||'').split('?')[0], status: res.status(), rows });
  });

  await page.goto('/logistics-map-live.html');
  await page.waitForSelector('#email', { timeout: 20000 });
  await page.fill('#email', process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw');
  await page.fill('#password', process.env.TEST_ADMIN_PASSWORD || '123456');
  await page.click('#loginBtn');
  await page.waitForTimeout(10000);

  const state = await page.evaluate(() => {
    const gate = document.getElementById('gate');
    return {
      gateClosed: !gate || getComputedStyle(gate).display === 'none',
      err: (document.getElementById('loginErr') || {}).textContent || '',
      text: (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    };
  });

  const served = dataCalls.filter(c => c.status === 200 && typeof c.rows === 'number' && c.rows > 0);
  console.log(JSON.stringify({ state, served: served.map(r => r.table + ': ' + r.rows) }, null, 1));

  expect(state.err, 'admin was refused').toBe('');
  expect(state.gateClosed, 'the gate did not open for an admin').toBe(true);
  expect(served.some(r => r.table === 'app_customer_map'), 'admin got no customer map').toBe(true);

  // And a reload must keep them in (the session path also runs doorCheck now).
  await page.reload();
  await page.waitForTimeout(9000);
  const afterReload = await page.evaluate(() => {
    const gate = document.getElementById('gate');
    return {
      gateClosed: !gate || getComputedStyle(gate).display === 'none',
      err: (document.getElementById('loginErr') || {}).textContent || '',
    };
  });
  console.log(JSON.stringify({ afterReload }, null, 1));
  expect(afterReload.gateClosed, 'an admin was thrown out on reload').toBe(true);
});
