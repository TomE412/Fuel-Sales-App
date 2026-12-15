// The stubbed tests prove the LOGIC. This one proves the queries the
// reconcile builds are actually accepted by PostgREST and come back with
// what we expect - a stub cannot catch a column name the server rejects,
// or an .in() list it will not parse.
const { test, expect } = require('@playwright/test');

test('the reconcile works against the real database', async ({ page }) => {
  const wire = [];
  page.on('response', async (res) => {
    const u = res.url();
    if (!/supabase\.co\/rest\/v1\//.test(u)) return;
    const table = (u.split('/rest/v1/')[1] || '').split('?')[0];
    const sel = decodeURIComponent((u.match(/[?&]select=([^&]*)/) || [])[1] || '');
    let bytes = 0;
    try { bytes = (await res.body()).length; } catch {}
    wire.push({ table, select: sel, status: res.status(), bytes });
  });

  await page.goto('/dashboard/');
  await page.waitForSelector('#dash-email', { timeout: 20000 });
  await page.fill('#dash-email', process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw');
  await page.fill('#dash-password', process.env.TEST_ADMIN_PASSWORD || '123456');
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(12000);

  const heldBefore = await page.evaluate('SYNC.sales.rows.length');
  expect(heldBefore, 'the first load pulled no sales').toBeGreaterThan(0);

  // Force the reconcile to be due and run one more poll.
  wire.length = 0;
  const outcome = await page.evaluate(async () => {
    SYNC.sales.lastReconcile = 0;
    SYNC.assign.lastReconcile = 0;
    const before = SYNC.sales.rows.length;
    let threw = null;
    try { await fetchData(); } catch (e) { threw = String(e.message || e); }
    return { before, after: SYNC.sales.rows.length, threw };
  });

  const sweeps = wire.filter(w => w.select === 'id' || w.select === 'sale_id');
  const decoded = wire.reduce((s, w) => s + w.bytes, 0);

  console.log(JSON.stringify({
    outcome,
    sweeps: sweeps.map(s => `${s.table} select=${s.select} HTTP ${s.status} ${(s.bytes/1024).toFixed(1)} kB decoded`),
    everyCallThisPoll: wire.map(w => `${w.table} select=${w.select.slice(0,24)} HTTP ${w.status}`),
    totalDecodedKB: +(decoded / 1024).toFixed(1),
  }, null, 1));

  // The sweeps must have been issued, and accepted.
  expect(sweeps.length, 'no key-only sweep reached the server').toBeGreaterThan(0);
  sweeps.forEach(s => expect(s.status, `${s.table} sweep rejected`).toBe(200));
  // It must not have thrown, and must not have emptied a healthy board.
  expect(outcome.threw).toBeNull();
  expect(outcome.after).toBe(outcome.before);
});
