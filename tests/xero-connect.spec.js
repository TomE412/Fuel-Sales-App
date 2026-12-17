const { test, expect } = require('@playwright/test');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASS  = process.env.TEST_ADMIN_PASSWORD;

async function signIn(page, query) {
  await page.goto('/accounts/' + (query || ''));
  await page.fill('input[type=email]', EMAIL);
  await page.fill('input[type=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await page.waitForTimeout(6000);
}

test.describe('the Xero connection panel', () => {
  test.skip(!EMAIL || !PASS, 'needs TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD');

  test('the export window carries a connection strip and a Connect button', async ({ page }) => {
    await signIn(page);
    await page.click('#xero-btn');
    await page.waitForTimeout(2500);

    const strip = page.locator('#xero-conn');
    await expect(strip).toBeVisible();

    // Either state is correct - what must never happen is a blank strip or
    // a crash. This deliberately accepts BOTH so the test does not go red
    // the first time someone genuinely connects.
    const txt = (await strip.innerText()).toLowerCase();
    expect(txt).toMatch(/connected/);
    await expect(page.locator('#xero-conn-btn')).toHaveText(/connect to xero|reconnect/i);
  });

  test('the module exposes exactly what the buttons call', async ({ page }) => {
    await signIn(page);
    const shape = await page.evaluate(() => ({
      exists:  typeof XeroConn !== 'undefined',
      load:    typeof XeroConn !== 'undefined' && typeof XeroConn.load === 'function',
      connect: typeof XeroConn !== 'undefined' && typeof XeroConn.connect === 'function',
      paint:   typeof XeroConn !== 'undefined' && typeof XeroConn.paint === 'function'
    }));
    expect(shape).toEqual({ exists: true, load: true, connect: true, paint: true });
  });

  test('coming back from Xero says what happened and tidies the address bar', async ({ page }) => {
    const said = [];
    page.on('dialog', d => { said.push(d.message()); d.accept(); });

    await signIn(page, '?xero=cancelled');
    await page.waitForTimeout(1500);

    expect(said.join(' ')).toMatch(/cancelled/i);
    expect(page.url()).not.toContain('xero=');
  });

  test('a refusal from Xero is repeated in Xero\'s own words', async ({ page }) => {
    const said = [];
    page.on('dialog', d => { said.push(d.message()); d.accept(); });

    await signIn(page, '?xero=error&why=That%20link%20was%20already%20used');
    await page.waitForTimeout(1500);

    expect(said.join(' ')).toContain('That link was already used');
  });

  test('nothing in the tracker can create a Xero invoice yet', async ({ page }) => {
    await signIn(page);
    // Step one is the connection only. If something starts creating invoices
    // before the mapping work is done, this is the test that should fail.
    const found = await page.evaluate(() =>
      /api\.xero\.com\/api\.xro/.test(document.documentElement.innerHTML));
    expect(found).toBe(false);
  });

  test('the Xero credentials stay invisible to the apps', async ({ page }) => {
    await signIn(page);
    // xero_connection holds exactly one row. A signed-in admin - the most
    // privileged person who uses these apps - must still see none of it.
    const seen = await page.evaluate(async () => {
      const t = await sb.from('xero_connection').select('*');
      const o = await sb.from('xero_oauth_state').select('*');
      return {
        connectionRows: (t.data || []).length,
        ticketRows:     (o.data || []).length,
        anyTokenField:  (t.data || []).some(r => 'refresh_token' in r)
      };
    });
    expect(seen).toEqual({ connectionRows: 0, ticketRows: 0, anyTokenField: false });
  });

  test('the status view tells the screen what it needs and nothing more', async ({ page }) => {
    await signIn(page);
    const row = await page.evaluate(async () => {
      const s = await sb.from('xero_connection_status').select('*').maybeSingle();
      return s.error ? { err: s.error.message } : s.data;
    });
    expect(row.err).toBeUndefined();
    expect(Object.keys(row).sort()).toEqual([
      'access_expires_at','connected','connected_at','connected_by','last_error','tenant_name'
    ]);
    expect('refresh_token' in row).toBe(false);
    expect('access_token' in row).toBe(false);
  });
});
