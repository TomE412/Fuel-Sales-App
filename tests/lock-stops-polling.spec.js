// A locked board must stop talking to the database.
//
// The three polling timers start when the script loads and never stop, so
// before 15 Dec 2026 a TV sitting on the PIN lock screen kept pulling live
// sales every 30 seconds all night. The session is still valid behind the
// lock, so those requests SUCCEEDED - real data, fetched into a screen
// nobody was looking at, and billed as egress.
const { test, expect } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

function watch(page, bag){
  page.on('response', async (res) => {
    const u = res.url();
    if (!/supabase\.co\/rest\/v1\//.test(u)) return;
    bag.push({ table: (u.split('/rest/v1/')[1]||'').split('?')[0], status: res.status() });
  });
}

test('a signed-out screen does not poll the database at all', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const calls = [];
  watch(page, calls);

  await page.goto('/dashboard/');
  await page.waitForTimeout(8000);   // long enough for the old startup calls

  console.log(JSON.stringify({ callsWhileLoggedOut: calls }, null, 1));
  // It used to fire alert_settings + app_customer_retention here and collect
  // two 401s on every single page load.
  expect(calls, 'a logged-out screen is still querying').toEqual([]);
});

test('a locked board stops polling, and catches up when unlocked', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const calls = [];
  watch(page, calls);

  await page.goto('/dashboard/');
  await page.waitForSelector('#dash-email', { timeout: 20000 });
  await page.fill('#dash-email', E);
  await page.fill('#dash-password', P);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(12000);

  expect(await page.evaluate('boardIsLive()'), 'board not live after sign-in').toBe(true);

  // Lock it, then sit there for longer than the 30-second poll.
  await page.evaluate('lockNow()');
  expect(await page.evaluate('boardIsLive()'), 'still live while locked').toBe(false);

  calls.length = 0;
  await page.waitForTimeout(35000);          // one full poll cycle, locked

  console.log(JSON.stringify({ callsWhileLocked: calls }, null, 1));
  expect(calls, 'a locked board is still pulling data').toEqual([]);

  // Unlocking must bring it straight back, not leave it stale for 5 minutes.
  calls.length = 0;
  await page.evaluate(`
    lockBuf = '123456';
    checkLockPin();
  `);
  await page.waitForTimeout(9000);

  const tables = [...new Set(calls.map(c => c.table))];
  console.log(JSON.stringify({ afterUnlock: tables }, null, 1));
  expect(await page.evaluate('boardIsLive()')).toBe(true);
  expect(calls.length, 'unlocking did not refresh anything').toBeGreaterThan(0);
  expect(tables, 'the sales did not reload on unlock').toContain('sales');
});
