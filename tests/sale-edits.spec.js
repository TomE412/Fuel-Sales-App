// Accounts correcting a sale's figures in the tracker.
//
// The litres a rep logs is an ORDER. What gets invoiced is what the truck
// actually delivered - a customer who could only take 8,000 of a 10,000 litre
// load has to be invoiced for 8,000.
//
// What is pinned here is the COLUMN PAIRING, not the arithmetic. Each pairing
// is a check constraint in the database:
//   - a TBA sale is price_tba true AND price exactly 0
//   - a priced sale is price_tba false AND 1.00-3.00
//   - cost_special cannot be set with no cost_price behind it
// Get a pairing wrong and the database refuses the write - the figure simply
// never saves, which is the hardest kind of bug to see from the screen.
const { test, expect } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

const SALE = `(over) => Object.assign({
  id: 1042, date: '2026-12-10', deliveryDate: '2026-12-12',
  customer: 'Grainco', location: 'Marondera',
  litres: 10000, price: 1.42, cost: 1.30, value: 14200,
  fuelType: 'Diesel', rep: 'Carrie Watson', status: 'delivered',
  priceTba: false, costSpecial: false, costCheckAt: null, costCheckBy: null,
  deliveryNote: 'DN-4471', invoiceNo: 'INV-1041',
  xeroExportedAt: null, xeroUnlockedAt: null,
  editedAt: null, editedBy: '', editLog: '', notes: ''
}, over || {})`;

async function bootAccounts(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/accounts/');
  await page.waitForSelector('#acc-email', { timeout: 20000 });
  await page.fill('#acc-email', E);
  await page.fill('#acc-password', P);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(10000);
  await page.evaluate(`window.mkSale = ${SALE};`);
  return errs;
}

async function bootAdmin(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/admin/');
  await page.waitForTimeout(2300);
  await page.evaluate(`window.mkSale = ${SALE};`);
  return errs;
}

// field, what the sale holds now, what gets typed, and what must come back.
const CASES = [
  // --- litres -------------------------------------------------------------
  ['litres', {},                 '8000',   { patch: { litres: 8000 } },
   'the customer could only take 8,000'],
  ['litres', {},                 '8,000',  { patch: { litres: 8000 } },
   'a typed comma is not a typing error'],
  ['litres', {},                 ' 8000 ', { patch: { litres: 8000 } },
   'stray spaces are trimmed'],
  ['litres', {},                 '10000',  { noop: true },
   'clicking away without changing it writes nothing'],
  ['litres', {},                 '0',      { bad: /bigger than zero/ },
   'a zero-litre sale is meaningless'],
  ['litres', {},                 '',       { bad: /bigger than zero/ },
   'litres can never be blank'],
  ['litres', {},                 '41000',  { bad: /40,000/ },
   'the database caps a single sale at 40,000'],
  ['litres', {},                 'ten',    { bad: /not a number/ },
   'words are refused before the database sees them'],

  // --- price --------------------------------------------------------------
  ['price',  {},                 '1.50',
   { patch: { price_per_litre: 1.5, price_tba: false } },
   'a new price also says it is no longer TBA'],
  ['price',  { priceTba: true, price: 0 }, '1.42',
   { patch: { price_per_litre: 1.42, price_tba: false } },
   'pricing a TBA sale must clear the TBA flag, or the write is refused'],
  ['price',  {},                 '',
   { patch: { price_per_litre: 0, price_tba: true } },
   'emptying the box puts it back to TBA, stored as exactly 0'],
  ['price',  { priceTba: true, price: 0 }, '',  { noop: true },
   'already TBA, so nothing to write'],
  ['price',  {},                 '0.90',   { bad: /\$1\.00 and \$3\.00/ },
   'below the band the database allows'],
  ['price',  {},                 '3.50',   { bad: /\$1\.00 and \$3\.00/ },
   'above the band the database allows'],

  // --- cost ---------------------------------------------------------------
  ['cost',   {},                 '1.28',
   { patch: { cost_price: 1.28, cost_check_at: null, cost_check_by: null } },
   'a new cost clears the below-cost sign-off, so it gets looked at again'],
  ['cost',   { cost: null },     '1.30',
   { patch: { cost_price: 1.3, cost_check_at: null, cost_check_by: null } },
   'filling in a cost the rep left blank'],
  ['cost',   { costSpecial: true }, '',
   { patch: { cost_price: null, cost_special: false,
              cost_check_at: null, cost_check_by: null } },
   'clearing the cost must clear the special-cost star with it'],
  ['cost',   { cost: null },     '',       { noop: true },
   'already blank'],
  ['cost',   {},                 '6',      { bad: /\$0\.01 and \$5\.00/ },
   'a cost that high is a typing error'],
  ['cost',   {},                 '0',      { bad: /\$0\.01 and \$5\.00/ },
   'zero cost is not "unknown" - it makes every sale look profitable']
];

function runCases(label, call){
  test(label, async ({ page }) => {
    const errs = await call.boot(page);
    for (const [field, over, typed, want, why] of CASES){
      const got = await page.evaluate(
        `${call.fn}(mkSale(${JSON.stringify(over)}), ${JSON.stringify(field)}, ${JSON.stringify(typed)})`);
      const note = field + ' "' + typed + '" \u2014 ' + why;
      if (want.noop){
        expect(got.noop, note).toBe(true);
        expect(got.patch, note).toBeNull();
      } else if (want.bad){
        expect(got.bad, note).toMatch(want.bad);
        expect(got.patch, note).toBeNull();   // nothing is written on a refusal
      } else {
        expect(got.bad, note).toBeNull();
        expect(got.patch, note).toEqual(want.patch);
      }
    }
    expect(errs).toEqual([]);
  });
}

runCases('/accounts/ applies the database\'s own rules to a typed figure',
         { boot: bootAccounts, fn: 'figureChange' });
runCases('/admin/ applies exactly the same rules',
         { boot: bootAdmin, fn: 'AccountsApp.figureChange' });

// How the change reads back in the log. "not known" and "TBA" are different
// facts and must not collapse into each other, or a cost nobody filled in
// reads as a price nobody has quoted.
test('the log says what the figure was and what it became', async ({ page }) => {
  await bootAccounts(page);
  const out = await page.evaluate(`({
    litres:    figureText('litres', 10000),
    litresNil: figureText('litres', null),
    price:     figureText('price', 1.42),
    priceNil:  figureText('price', null),
    cost:      figureText('cost', 1.3),
    costNil:   figureText('cost', null)
  })`);
  console.log(JSON.stringify(out, null, 1));
  expect(out.litres).toBe('10,000');
  expect(out.price).toBe('$1.420');
  expect(out.cost).toBe('$1.300');
  expect(out.priceNil).toBe('TBA');
  expect(out.costNil).toBe('not known');
  expect(out.litresNil).toBe('not known');
});

test.describe('the tracker itself', () => {

  // A locked sale's invoice is already in Xero. Showing an editable box there
  // invites the two to disagree with nothing on screen to say so.
  test('a locked sale shows figures, an unlocked one shows boxes', async ({ page }) => {
    for (const [name, boot, ns] of [['accounts', bootAccounts, ''],
                                    ['admin', bootAdmin, 'AccountsApp.']]){
      await boot(page);
      const out = await page.evaluate(`(() => {
        const open = ${ns}numBox(mkSale(), 'litres', 10000, 70, 'red', '0');
        return { open: open, type: /type="([a-z]+)"/.exec(open)[1] };
      })()`);
      // text, never number: a number input changes its own value on a stray
      // scroll wheel, and these are the figures an invoice is built from.
      expect(out.type, name).toBe('text');
      expect(out.open, name).toContain('saveFigure(');
      expect(out.open, name).toContain("'litres'");
    }
  });

  test('both trackers show the order number, and the columns still line up',
    async ({ page }) => {
    const seen = {};
    for (const [name, boot] of [['accounts', bootAccounts], ['admin', bootAdmin]]){
      await boot(page);
      // The colspan lives only on the "nothing to show" row, and once real
      // rows load that row is gone - reading it off a loaded table got
      // whatever the timing happened to leave behind, which is why this
      // passed alone and failed in a full run. So ask for a search nothing
      // can match: that is the state the row exists for.
      seen[name] = await page.evaluate(`(() => {
        const ths  = [...document.querySelectorAll('#track-body')][0]
                       .parentElement.querySelectorAll('th[data-k]');
        const keys = [...ths].map(t => t.dataset.k);
        // typeof, not window.AccountsApp: admin declares it with const at the
        // top level of a script, which is script-scoped and never becomes a
        // property of window. The bare name resolves; window.AccountsApp does
        // not, and reading it took the accounts branch inside admin.
        const draw = typeof AccountsApp !== 'undefined'
          ? AccountsApp.renderTracker : renderTracker;
        const box  = document.getElementById('track-search');
        const held = box.value;
        box.value = 'zzzz-no-such-customer-zzzz';
        draw();
        const cell = document.querySelector('#track-body td[colspan]');
        const span = cell ? +cell.getAttribute('colspan') : undefined;
        const msg  = cell ? cell.textContent.trim() : '';
        box.value = held;
        draw();
        return { keys: keys, heads: ths.length, colspan: span, msg: msg };
      })()`);
      console.log(name + ': ' + JSON.stringify(seen[name]));
      // The order number is the sale's own id - every sale already had one,
      // it was simply never shown.
      expect(seen[name].keys[0], name).toBe('id');
      // A colspan that disagrees with the heading count leaves the "no sales"
      // row short, which looks like a broken table.
      expect(seen[name].msg, name).toMatch(/No sale matches/);
      expect(seen[name].colspan, name).toBe(seen[name].heads);
    }
    // Admin has no Invoiced column; everything up to it must match.
    expect(seen.admin.keys).toEqual(seen.accounts.keys.filter(k => k !== 'invoiced'));
  });
});
