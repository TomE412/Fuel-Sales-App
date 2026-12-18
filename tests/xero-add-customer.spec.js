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

// Opens Export to Xero, then the matching window, and waits for it to finish
// reading the 973 Xero contacts.
async function openMatching(page) {
  await page.click('#xero-btn');
  await page.waitForTimeout(2000);
  await page.click('button:has-text("Customer matching")');
  await expect(page.locator('#xmatch-add')).toBeVisible({ timeout: 45000 });
  await expect(page.locator('button:has-text("+ Add a customer from Xero")'))
    .toBeVisible({ timeout: 45000 });
}

test.describe('adding a customer from Xero', () => {
  test.skip(!EMAIL || !PASS, 'needs TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD');
  test.setTimeout(150000);

  test('the matching window offers Add a customer from Xero', async ({ page }) => {
    await signIn(page);
    await openMatching(page);

    // Closed by default: the panel is an action, not clutter on the screen.
    await expect(page.locator('#xadd-search')).toHaveCount(0);

    await page.click('button:has-text("+ Add a customer from Xero")');
    await expect(page.locator('#xadd-search')).toBeVisible();

    // Add is dead until a real Xero contact is chosen, so a half-filled
    // panel cannot create a nameless customer.
    const addBtn = page.locator('#xmatch-add button:has-text("Add customer")');
    await expect(addBtn).toBeDisabled();
  });

  test('one letter is not enough; a real name offers the contact', async ({ page }) => {
    await signIn(page);
    await openMatching(page);
    await page.click('button:has-text("+ Add a customer from Xero")');

    await page.fill('#xadd-search', 'f');
    await expect(page.locator('text=Type at least two letters')).toBeVisible();

    // "Frupac" is a real Xero contact and is already on the customer list,
    // so it must be offered as ALREADY USED, never as something to add.
    await page.fill('#xadd-search', 'frupac');
    await page.waitForTimeout(500);
    await expect(page.locator('#xmatch-add')).toContainText(/already used by/i);
    await expect(page.locator('#xmatch-add button:has-text("Add customer")')).toBeDisabled();
  });

  test('nonsense finds nothing and still cannot add', async ({ page }) => {
    await signIn(page);
    await openMatching(page);
    await page.click('button:has-text("+ Add a customer from Xero")');

    await page.fill('#xadd-search', 'qqzzxx');
    await page.waitForTimeout(400);
    await expect(page.locator('text=No Xero contact matches that')).toBeVisible();
    await expect(page.locator('#xmatch-add button:has-text("Add customer")')).toBeDisabled();
  });

  test('picking a free contact fills the invoice name and enables Add', async ({ page }) => {
    await signIn(page);
    await openMatching(page);
    await page.click('button:has-text("+ Add a customer from Xero")');

    // Search a common word and take whatever free contact comes back, rather
    // than hard-coding a name that may get linked or renamed later.
    await page.fill('#xadd-search', 'tra');
    await page.waitForTimeout(500);
    const rows = page.locator('#xmatch-add div[onclick^="XeroMatch.pickContact"]');
    const n = await rows.count();
    test.skip(n === 0, 'no free Xero contact matched "tra" today');

    await rows.first().click();
    await expect(page.locator('text=Invoice name, from Xero')).toBeVisible();

    // The short name is guessed from the Xero name, with the company
    // suffix dropped - so it is never blank on arrival.
    const short = await page.inputValue('#xmatch-add input[oninput*="\'app\'"]');
    expect(short.length).toBeGreaterThan(0);
    expect(short).not.toMatch(/\(pvt\)\s*ltd$/i);

    await expect(page.locator('#xmatch-add button:has-text("Add customer")')).toBeEnabled();

    // Nothing is written until Add is pressed. Cancel must leave no trace.
    await page.click('#xmatch-add button:has-text("Cancel")');
    await expect(page.locator('#xadd-search')).toHaveCount(0);
  });

  test('the window still says the app never creates a Xero contact', async ({ page }) => {
    await signIn(page);
    await openMatching(page);
    // The direction of travel matters: Xero is the master, always.
    await expect(page.locator('#xmatch-modal'))
      .toContainText(/never creates a Xero contact/i);
  });
});
