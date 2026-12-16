// Sorting the sales tracker on two columns at once.
//
// The complaint this answers: clicking Status gives you all the pending sales
// together, which is right, but the dates inside that group came out jumbled.
// Somebody working down a list of what still has to be invoiced needs the
// group AND the order the work happened in, at the same time.
//
// So the second level is not an option anyone has to find - it is always on.
// Whatever column you click, rows fall into Ordered-date order inside it,
// newest first, and newest order number first where two share a date.
const { test, expect } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

// Deliberately shuffled, and deliberately NOT in id order, so a sort that
// quietly does nothing cannot pass by accident.
const ROWS = [
  { id: 7, date: '2026-12-02', status: 'pending',   customer: 'Bravo', litres: 100 },
  { id: 3, date: '2026-12-09', status: 'delivered', customer: 'Alpha', litres: 900 },
  { id: 9, date: '2026-12-02', status: 'pending',   customer: 'Alpha', litres: 300 },
  { id: 1, date: '2026-12-11', status: 'pending',   customer: 'Alpha', litres: 500 },
  { id: 5, date: '2026-12-05', status: 'delivered', customer: 'Bravo', litres: 700 },
  { id: 2, date: '2026-12-11', status: 'delivered', customer: 'Alpha', litres: 200 }
];

async function bootAccounts(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/accounts/');
  await page.waitForSelector('#acc-email', { timeout: 20000 });
  await page.fill('#acc-email', E);
  await page.fill('#acc-password', P);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(10000);
  return errs;
}

async function bootAdmin(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/admin/');
  await page.waitForTimeout(2300);
  return errs;
}

// A sort is run on a COPY, so one case cannot poison the next.
const run = (fn, key, dir) =>
  `${fn}(${JSON.stringify(ROWS)}.slice(), ${JSON.stringify(key)}, ${dir})
     .map(r => r.id)`;

function suite(label, boot, fn){
  test.describe(label, () => {

    test('Status groups the rows AND the dates inside each group run in order',
      async ({ page }) => {
        const errs = await boot(page);
        const ids = await page.evaluate(run(fn, 'status', -1));
        console.log('status desc -> ' + ids.join(', '));
        // dir -1 puts 'pending' before 'delivered' (reverse alphabetical).
        // Pending:   11th(#1), 2nd(#7), 2nd(#9)  -> newest date first,
        //            and within 02/12 the newer order number first.
        // Delivered: 11th(#2), 9th(#3), 5th(#5)
        expect(ids).toEqual([1, 9, 7, 2, 3, 5]);
        expect(errs).toEqual([]);
      });

    test('reversing Status swaps the groups but NOT the dates inside them',
      async ({ page }) => {
        await boot(page);
        const ids = await page.evaluate(run(fn, 'status', 1));
        console.log('status asc  -> ' + ids.join(', '));
        // Groups swap over; each group is still newest-date-first. A plain
        // "* dir" on the second level would have flipped these to oldest
        // first, which is the bug this test exists to stop.
        expect(ids).toEqual([2, 3, 5, 1, 9, 7]);
      });

    test('the same holds for a text column like Customer', async ({ page }) => {
      await boot(page);
      const ids = await page.evaluate(run(fn, 'customer', 1));
      console.log('customer asc -> ' + ids.join(', '));
      // Alpha: 11th(#2), 11th(#1), 9th(#3), 2nd(#9) | Bravo: 5th(#5), 2nd(#7).
      // #2 lands ahead of #1 because they share 11/12 and the last tie-break
      // is the newest order number - the same rule the Status case shows
      // putting #9 ahead of #7.
      expect(ids).toEqual([2, 1, 3, 9, 5, 7]);
    });

    test('a number column still sorts on the number, dates breaking the ties',
      async ({ page }) => {
        await boot(page);
        const ids = await page.evaluate(run(fn, 'litres', -1));
        console.log('litres desc -> ' + ids.join(', '));
        expect(ids).toEqual([3, 5, 1, 9, 2, 7]);   // 900,700,500,300,200,100
      });

    // Sorting BY a date is already chronological, so a date second level
    // would be a no-op. The order number is the only tie-break left.
    test('sorting by a date breaks ties on the order number, newest first',
      async ({ page }) => {
        await boot(page);
        const ids = await page.evaluate(run(fn, 'date', -1));
        console.log('date desc   -> ' + ids.join(', '));
        expect(ids).toEqual([2, 1, 3, 5, 9, 7]);
      });

    test('sorting by the order number is left alone', async ({ page }) => {
      await boot(page);
      const ids = await page.evaluate(run(fn, 'id', -1));
      console.log('order desc  -> ' + ids.join(', '));
      expect(ids).toEqual([9, 7, 5, 3, 2, 1]);
    });
  });
}

suite('/accounts/', bootAccounts, 'sortSales');
suite('/admin/',    bootAdmin,    'AccountsApp.sortSales');
