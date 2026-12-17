const { test } = require('@playwright/test');
test('can a signed-in admin actually read the xero tokens', async ({ page }) => {
  await page.goto('/accounts/');
  await page.fill('input[type=email]', process.env.TEST_ADMIN_EMAIL);
  await page.fill('input[type=password]', process.env.TEST_ADMIN_PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForTimeout(6000);
  const out = await page.evaluate(async () => {
    const r = {};
    // The table HAS one row. If RLS is doing its job a client sees zero.
    const t = await sb.from('xero_connection').select('*');
    r.connection = { rows: (t.data || []).length, err: t.error ? t.error.message : null };
    r.tokenVisible = !!(t.data && t.data[0] && 'refresh_token' in t.data[0]);
    const o = await sb.from('xero_oauth_state').select('*');
    r.tickets = { rows: (o.data || []).length, err: o.error ? o.error.message : null };
    // And a write attempt, which RLS DOES refuse loudly.
    const w = await sb.from('xero_connection').update({ tenant_name: 'hack' }).eq('id', 1);
    r.writeRefused = w.error ? w.error.message.slice(0, 60) : 'NOT REFUSED - WRONG';
    return r;
  });
  console.log(JSON.stringify(out, null, 1));
});
