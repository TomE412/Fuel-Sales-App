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

    // The view does not exist until the migration is run, so the honest
    // answer at this point is "not connected" - not a crash, not a blank.
    const txt = (await strip.innerText()).toLowerCase();
    expect(txt).toContain('not connected');
    await expect(page.locator('#xero-conn-btn')).toHaveText(/connect to xero/i);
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
});
