// Accounts adding a sale a rep never logged.
//
// Two separate things are pinned here, and they fail in different ways:
//
//   aeCheck() is what the person sees - a refusal in plain words before
//   anything is sent. Get it wrong and they get Postgres's wording instead,
//   or worse, a sale that saves with figures nobody meant.
//
//   aeRow() is the row itself. Several of its columns are PAIRED by check
//   constraints in the database: a TBA sale must be price_tba true AND price
//   exactly 0. Break a pairing and the insert is rejected outright - the form
//   just refuses to save and nothing on screen explains why.
const { test, expect } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

const TODAY = '2026-12-16';

// A filled-in form, as aeRead() hands it over.
const FORM = `(over) => Object.assign({
  date: '${TODAY}', deliv: '${TODAY}',
  cust: 'Grainco', loc: 'Marondera', repId: 'r-1',
  fuel: 'Diesel', term: 'COD', tba: false,
  litres: 10000, price: 1.42, cost: 1.3,
  dn: 'DN-4471', inv: 'INV-1042'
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
  await page.evaluate(`window.mkForm = ${FORM};`);
  return errs;
}

async function bootAdmin(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/admin/');
  await page.waitForTimeout(2300);
  await page.evaluate(`window.mkForm = ${FORM};`);
  return errs;
}

// what to override, what must come back, and why it matters
const REFUSALS = [
  [{},                                  null,                      'a complete form saves'],
  [{ date: '' },                        /Pick the date/,           'no date at all'],
  [{ date: '2027-01-01', deliv: '2027-01-01' }, /in the future/,   'sold in the future'],
  [{ deliv: '2027-01-01' },             /in the future/,           'delivered in the future'],
  [{ deliv: '2026-12-01' },             /delivered before it was sold/,
                                                                   'delivered before it was sold'],
  [{ cust: 'AB' },                      /3 letters/,               'the database needs 3 characters'],
  [{ repId: '' },                       /who sold it/,             'no rep picked'],
  [{ litres: 0 },                       /how many litres/,         'zero litres'],
  [{ litres: null },                    /how many litres/,         'litres left empty'],
  [{ litres: 41000 },                   /40,000/,                  'over the database cap'],
  [{ price: null },                     /price per litre, or tick TBA/,
                                                                   'no price and not TBA'],
  [{ price: 0.9 },                      /\$1\.00 and \$3\.00/,     'below the allowed band'],
  [{ price: 3.5 },                      /\$1\.00 and \$3\.00/,     'above the allowed band'],
  [{ tba: true, price: null },          null,                      'TBA needs no price'],
  [{ cost: null },                      null,                      'cost may be left unknown'],
  [{ cost: 6 },                         /\$0\.01 and \$5\.00/,     'a cost that high is a typo'],
  [{ cost: 0 },                         /\$0\.01 and \$5\.00/,     'zero cost is not "unknown"'],
  [{ dn: '', inv: '' },                 null,                      'note and invoice are optional']
];

function suite(label, boot, ns){
  test.describe(label, () => {

    test('refuses in plain words, before anything is sent', async ({ page }) => {
      const errs = await boot(page);
      for (const [over, want, why] of REFUSALS){
        const got = await page.evaluate(
          `${ns}aeCheck(mkForm(${JSON.stringify(over)}), '${TODAY}')`);
        const note = why + '  ' + JSON.stringify(over);
        if (want === null) expect(got, note).toBeNull();
        else expect(got, note).toMatch(want);
      }
      expect(errs).toEqual([]);
    });

    test('the row it builds keeps the paired columns together', async ({ page }) => {
      await boot(page);
      const r = await page.evaluate(
        `${ns}aeRow(mkForm(), 'Marshal', 'cust-9', 'Carrie Watson')`);
      console.log(JSON.stringify(r, null, 1));

      expect(r.price_per_litre).toBe(1.42);
      expect(r.price_tba).toBe(false);
      expect(r.litres).toBe(10000);
      expect(r.cost_price).toBe(1.3);
      expect(r.customer).toBe('Grainco');
      expect(r.customer_id).toBe('cust-9');
      expect(r.rep_id).toBe('r-1');
      expect(r.rep_name).toBe('Carrie Watson');
      // Delivered, because it is being keyed in so it can be invoiced -
      // anything else means a second trip to mark it delivered.
      expect(r.status).toBe('delivered');
      // Flagged, so an office entry can still be told apart from a rep's own.
      expect(r.back_entered).toBe(true);
      expect(r.back_entered_by).toBe('Marshal');
      expect(r.paid).toBe(false);
      // An invoice number IS the sale being invoiced.
      expect(r.invoice_no).toBe('INV-1042');
      expect(r.invoiced).toBe(true);
      expect(r.delivery_note_no).toBe('DN-4471');
    });

    test('a TBA sale is stored the one way the database accepts',
      async ({ page }) => {
        await boot(page);
        const r = await page.evaluate(
          `${ns}aeRow(mkForm({ tba: true, price: null }), 'Marshal', null, 'Ivy')`);
        // price_tba true AND price EXACTLY 0. Either half alone is rejected.
        expect(r.price_tba).toBe(true);
        expect(r.price_per_litre).toBe(0);
      });

    test('no delivery note or invoice number means those columns are left alone',
      async ({ page }) => {
        await boot(page);
        const r = await page.evaluate(
          `${ns}aeRow(mkForm({ dn: '', inv: '' }), 'Marshal', null, 'Ivy')`);
        // Not set to '' - both carry a unique rule, and a second empty string
        // would collide with the first one ever saved.
        expect('delivery_note_no' in r).toBe(false);
        expect('invoice_no' in r).toBe(false);
        expect('invoiced' in r).toBe(false);
      });

    // Midday, so the stamp cannot land on the day before or after whichever
    // way the timezone is read. Harare is UTC+2.
    test('delivered_at lands on the delivery date, not on today', async ({ page }) => {
      await boot(page);
      const r = await page.evaluate(
        `${ns}aeRow(mkForm({ deliv: '2026-12-02' }), 'M', null, 'Ivy')`);
      console.log('delivered_at = ' + r.delivered_at);
      expect(r.delivered_at).toContain('2026-12-02');
      expect(r.delivery_date).toBe('2026-12-02');
    });

    test('the terms set the date the money is due', async ({ page }) => {
      await boot(page);
      const due = await page.evaluate(`({
        cod:    ${ns}aeDue('2026-12-16', 'COD'),
        seven:  ${ns}aeDue('2026-12-16', '7 days'),
        teen:   ${ns}aeDue('2026-12-16', '14 days'),
        month:  ${ns}aeDue('2026-12-16', '30 days'),
        over:   ${ns}aeDue('2026-12-28', '7 days')
      })`);
      console.log(JSON.stringify(due));
      expect(due.cod).toBe('2026-12-16');      // COD is the day it went out
      expect(due.seven).toBe('2026-12-23');
      expect(due.teen).toBe('2026-12-30');
      expect(due.month).toBe('2027-01-15');    // rolls into the new year
      expect(due.over).toBe('2027-01-04');     // and over the month end
    });

    // The date the form opens on. Built from local parts because Harare is
    // UTC+2: an ISO date is still yesterday until 2am, which would make
    // today's own sale fail the "not in the future" check.
    test('today is today in Harare, not in UTC', async ({ page }) => {
      await boot(page);
      const got = await page.evaluate(`${ns}aeToday()`);
      const here = await page.evaluate(`(() => { const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0')
             + '-' + String(d.getDate()).padStart(2,'0'); })()`);
      expect(got).toBe(here);
      expect(got).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });
}

suite('/accounts/', bootAccounts, '');
suite('/admin/',    bootAdmin,    'AccountsApp.');

test('both apps offer the button and the form', async ({ page }) => {
  for (const [name, boot] of [['accounts', bootAccounts], ['admin', bootAdmin]]){
    await boot(page);
    const out = await page.evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')]
        .find(b => /Add entry/.test(b.textContent));
      const ids = ['ae-date','ae-deliv','ae-cust','ae-loc','ae-rep','ae-fuel',
                   'ae-litres','ae-price','ae-tba','ae-cost','ae-term',
                   'ae-dn','ae-inv','ae-value','ae-err','ae-go']
        .filter(id => !document.getElementById(id));
      return { btn: !!btn, missing: ids };
    })()`);
    console.log(name + ': ' + JSON.stringify(out));
    expect(out.btn, name + ' has no Add entry button').toBe(true);
    expect(out.missing, name + ' is missing form fields').toEqual([]);
  }
});
