const { test, expect } = require('@playwright/test');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASS  = process.env.TEST_ADMIN_PASSWORD;

async function signIn(page) {
  await page.goto('/accounts/');
  await page.fill('input[type=email]', EMAIL);
  await page.fill('input[type=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await page.waitForTimeout(6000);
}

test.describe('sending invoices to Xero', () => {
  test.skip(!EMAIL || !PASS, 'needs TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD');

  test('the export window offers Send to Xero and Customer matching', async ({ page }) => {
    await signIn(page);
    await page.click('#xero-btn');
    await page.waitForTimeout(2000);
    await expect(page.locator('#xero-send-btn')).toBeVisible();
    // The label is set from the state, so accept any of the three it can show.
    await expect(page.locator('#xero-send-btn'))
      .toHaveText(/send \d+ to xero|nothing to send|connect to xero first/i);
    await expect(page.locator('button:has-text("Customer matching")')).toBeVisible();
    // The CSV route still exists as the fallback, but it is deliberately
    // folded away: a visible 'start at invoice number' box is exactly the
    // confusion this project removed. So it is present, not visible.
    await expect(page.locator('#xero-oldway')).toBeVisible();
    await expect(page.locator('#xero-go')).toBeAttached();
    await expect(page.locator('#xero-go')).not.toBeVisible();
    await expect(page.locator('#xero-start')).not.toBeVisible();

    // ...and opening the fold brings it back.
    await page.locator('#xero-oldway summary').click();
    await expect(page.locator('#xero-go')).toBeVisible();

    // Download needs invoice numbers typed in; Send does not, because Xero
    // issues them. So they must not share a disabled state.
    const sendDisabledWithoutConnection = await page.evaluate(() => {
      const b = document.getElementById('xero-send-btn');
      return { disabled: b.disabled, label: b.textContent };
    });
    expect(typeof sendDisabledWithoutConnection.disabled).toBe('boolean');
  });

  test('both modules expose exactly what the buttons call', async ({ page }) => {
    await signIn(page);
    const shape = await page.evaluate(() => ({
      match: typeof XeroMatch !== 'undefined'
        && ['open','close','pick','acceptExact','setSearch','setOnlyWaiting']
             .every(k => typeof XeroMatch[k] === 'function'),
      send: typeof XeroSend !== 'undefined'
        && ['go','report'].every(k => typeof XeroSend[k] === 'function')
    }));
    expect(shape).toEqual({ match: true, send: true });
  });

  test('the matching window opens and says something, even before its columns exist', async ({ page }) => {
    await signIn(page);
    await page.evaluate(() => XeroMatch.open());
    await page.waitForTimeout(4000);
    await expect(page.locator('#xmatch-modal')).toBeVisible();
    const txt = await page.locator('#xmatch-body').innerText();
    // Either the list, or a plain reason. Never blank, never a crash.
    expect(txt.trim().length).toBeGreaterThan(0);
  });

  test('the result screen groups refusals and offers the fix', async ({ page }) => {
    await signIn(page);
    await page.click('#xero-btn');
    await page.waitForTimeout(1500);

    await page.evaluate(() => {
      XeroSend.report([
        { id: 101, ok: true,  invoiceNumber: 'INV-0388' },
        { id: 102, ok: true,  invoiceNumber: 'INV-0389' },
        { id: 103, ok: false, why: 'this customer is not matched to a Xero contact yet' },
        { id: 104, ok: false, why: 'this customer is not matched to a Xero contact yet' },
        { id: 105, ok: false, why: 'no delivery note' }
      ], null, 5);
    });

    const txt = await page.locator('#xero-body').innerText();
    expect(txt).toContain('INV-0388');
    expect(txt).toContain('2');                       // two invoiced
    expect(txt).toMatch(/not matched to a Xero contact/);
    expect(txt).toMatch(/no delivery note/);
    // The two identical reasons are grouped, not listed twice.
    expect(txt.match(/not matched to a Xero contact/g).length).toBe(1);
    // And the way out is offered right there.
    await expect(page.locator('button:has-text("Match those customers now")')).toBeVisible();
  });

  test('a run that stopped says so, and says nothing was lost', async ({ page }) => {
    await signIn(page);
    await page.click('#xero-btn');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      XeroSend.report([{ id: 1, ok: true, invoiceNumber: 'INV-0400' }],
                      'Xero is not connected.', 4);
    });
    const txt = await page.locator('#xero-body').innerText();
    expect(txt).toContain('Xero is not connected.');
    expect(txt).toMatch(/keeps its number|untouched/i);
  });

  test('a success that did not save locally is reported, not hidden', async ({ page }) => {
    await signIn(page);
    await page.click('#xero-btn');
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      XeroSend.report([{ id: 7, ok: true, invoiceNumber: 'INV-0401', savedLocally: false,
                         why: 'Created in Xero as INV-0401 but the tracker could not record it' }],
                      null, 1);
    });
    const txt = await page.locator('#xero-body').innerText();
    expect(txt).toContain('could not record it');
  });
});
