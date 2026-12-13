// Telling the office an order has come in.
//
// Two halves, deliberately independent of each other:
//
//   THE NEW PILL  — worked out on the board from created_at. No server, no
//                   permissions, works offline. If everything else here is
//                   broken this still marks the order.
//   THE BUZZ      — a web push to whoever signed up inside the ops planner.
//
// The thing these tests care most about is that the two halves stay
// independent, and that the ops planner's phones and the rep app's phones
// cannot be confused for one another - a rep buzzed about all 26 of the
// day's orders would turn notifications off, and never turn them back on.

const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();

const FIXTURE = `
window.dayStr = function(off){
  var d = new Date(); d.setDate(d.getDate() + off);
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') +
         '-' + String(d.getDate()).padStart(2,'0');
};
window.seedAlerts = function(fresh, stale){
  SALES = [
    // Logged a moment ago - this is the one that should be marked.
    { id:101, customer:'Zuva Mutare', location:'Mutare', litres:36000,
      fuel_type:'Diesel', sale_date:dayStr(0), delivery_date:dayStr(2),
      status:'pending', delivered_at:null, rep_name:'Tom Eager CW', notes:'',
      created_at: fresh },
    // Logged hours ago - old news, no mark.
    { id:102, customer:'Khaya Cement', location:'Norton', litres:40000,
      fuel_type:'Diesel', sale_date:dayStr(-2), delivery_date:dayStr(3),
      status:'pending', delivered_at:null, rep_name:'Carrie Watson', notes:'',
      created_at: stale },
    // Just logged, but already delivered: closed, so nothing to flag.
    { id:103, customer:'Olivine Industries', location:'Harare', litres:18000,
      fuel_type:'Diesel', sale_date:dayStr(-1), delivery_date:dayStr(-1),
      status:'delivered', delivered_at:dayStr(-1)+'T09:00:00+02:00',
      rep_name:'Tom Eager CW', notes:'', created_at: fresh },
  ];
  FLEETMAP = { vehicles:[], trailers:[], drivers:[], pumps:[], contractors:[],
               pos:{}, assign:{} };
  PLACES = []; BOARD = []; CUSTNAMES = []; RIPE = []; CANCELLED = [];
};
`;

async function boot(page) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/ops/');
  await page.waitForTimeout(2300);
  return errs;
}

// Seeds the board AND puts the app in the state sign-in leaves it in. The
// sign-in screen is a fixed overlay that swallows every click until hidden.
const seed = (page, fresh, stale) => page.evaluate(
  ({ fx, fresh, stale }) => {
    (0, eval)(fx);
    seedAlerts(fresh, stale);
    document.getElementById('auth').classList.add('hidden');
    document.getElementById('app').classList.add('active');
    renderDeliveries();
  },
  { fx: FIXTURE, fresh: minsAgo(2), stale: minsAgo(180) });

/* ================= the NEW pill ================= */

test.describe('ops planner — marking an order that just landed', () => {

  test('isNewOrder answers on the clock, not on what this screen has seen',
    async ({ page }) => {
      await boot(page);

      const verdicts = await page.evaluate(() => {
        const at = m => new Date(Date.now() - m * 60000).toISOString();
        return {
          twoMinutes:    isNewOrder({ created_at: at(2) }),
          justUnder:     isNewOrder({ created_at: at(29) }),
          justOver:      isNewOrder({ created_at: at(31) }),
          hoursAgo:      isNewOrder({ created_at: at(600) }),
          // Rows written before the column existed must not all light up red.
          noTimestamp:   isNewOrder({ created_at: null }),
          missingField:  isNewOrder({}),
          rubbish:       isNewOrder({ created_at: 'not a date' }),
          // A clock skewed forward is still worth showing - an order nobody
          // can see is the worse of the two failures.
          fromTheFuture: isNewOrder({ created_at: at(-5) }),
        };
      });

      expect(verdicts.twoMinutes, 'logged 2 minutes ago').toBe(true);
      expect(verdicts.justUnder, 'logged 29 minutes ago').toBe(true);
      expect(verdicts.justOver, 'logged 31 minutes ago').toBe(false);
      expect(verdicts.hoursAgo, 'logged 10 hours ago').toBe(false);
      expect(verdicts.noTimestamp, 'no created_at at all').toBe(false);
      expect(verdicts.missingField, 'no created_at field').toBe(false);
      expect(verdicts.rubbish, 'unparseable created_at').toBe(false);
      expect(verdicts.fromTheFuture, 'created_at in the future').toBe(true);
    });

  test('the pill lands on the fresh order only, and never on a closed one',
    async ({ page }) => {
      const errs = await boot(page);
      await seed(page);

      const rows = page.locator('#loads-list .order-row');
      await expect(rows).toHaveCount(2);           // the delivered one is elsewhere

      // Zuva was logged two minutes ago.
      await expect(rows.filter({ hasText: 'Zuva Mutare' }).locator('.p-new'))
        .toHaveCount(1);
      // Khaya was logged three hours ago.
      await expect(rows.filter({ hasText: 'Khaya Cement' }).locator('.p-new'))
        .toHaveCount(0);
      // Olivine was logged two minutes ago but is already delivered - a
      // closed load has nothing left to ask of anybody.
      await expect(page.locator('#done-list .p-new')).toHaveCount(0);

      expect(realErrors(errs), `unexpected errors:\n${errs.join('\n')}`).toEqual([]);
    });

  test('the Loads tab count goes red while anything is new, and clears after',
    async ({ page }) => {
      await boot(page);
      await seed(page);

      const badge = page.locator('#bg-loads');
      await expect(badge).toHaveClass(/has-new/);

      // Age the fresh order past the half hour and redraw. The badge has to
      // clear itself, because the board redraws on a timer and nobody is
      // going to press anything to make it let go.
      await page.evaluate(() => {
        SALES.forEach(s => {
          s.created_at = new Date(Date.now() - 45 * 60000).toISOString();
        });
        renderDeliveries();
      });
      await expect(badge).not.toHaveClass(/has-new/);
      await expect(page.locator('.p-new')).toHaveCount(0);
    });

  test('the board asks for created_at, or nothing above can work',
    async () => {
      const ops = read('ops/index.html');
      const sel = ops.match(/\.select\('id,customer,customer_id[^')]*'\)/);
      expect(sel, 'could not find the loads query').not.toBeNull();
      expect(sel[0], 'the loads query must fetch created_at').toContain('created_at');
    });
});

/* ================= the buzz ================= */

test.describe('ops planner — new-order notifications', () => {

  test('the settings card is there and says what it does', async ({ page }) => {
    const errs = await boot(page);
    await seed(page);

    await page.locator('.mtab[data-p="set"]').click();
    await expect(page.locator('#p-set')).toHaveClass(/active/);

    const card = page.locator('#push-card');
    await expect(card).toBeVisible();
    // Whatever state it lands in, it must never sit on the placeholder.
    await expect(page.locator('#push-state')).not.toHaveText('Checking…');
    // And it must tell the truth about the fallback, so somebody who cannot
    // have notifications still knows where to look.
    await expect(page.locator('#p-set')).toContainText(/NEW|Home Screen|cannot do notifications|blocked/);

    expect(realErrors(errs), `unexpected errors:\n${errs.join('\n')}`).toEqual([]);
  });

  test('this app signs its phones up as ops, the rep app as sales', async () => {
    const ops = read('ops/index.html');
    const rep = read('index.html');

    // Every upsert into push_subscriptions must say which app it came from.
    const upserts = s => s.split("from('push_subscriptions').upsert(").slice(1);

    // Read as far as the closing of the payload object rather than a fixed
    // number of characters: one of these carries a long explanatory comment,
    // and a window that happened to end mid-comment would fail on a file
    // that is perfectly correct.
    const payload = u => u.slice(0, u.indexOf('}, { onConflict'));

    const opsUp = upserts(ops);
    expect(opsUp.length, 'the planner should subscribe in two places').toBe(2);
    for (const u of opsUp) expect(payload(u)).toMatch(/app:\s*PUSH_APP/);
    expect(ops).toMatch(/const PUSH_APP\s*=\s*'ops'/);

    const repUp = upserts(rep);
    expect(repUp.length, 'the rep app should subscribe in two places').toBe(2);
    for (const u of repUp) expect(payload(u)).toMatch(/app:\s*'sales'/);
  });

  test('the ops test button tests THIS app, not a rep-app phone', async () => {
    const ops = read('ops/index.html');
    const call = ops.match(/invoke\('notify-rep',\s*\{[^}]*stage:\s*'test'[^}]*\}/s);
    expect(call, 'could not find the ops test-push call').not.toBeNull();
    expect(call[0], 'the test must name this app, or it proves the wrong phone')
      .toMatch(/app:\s*PUSH_APP/);
  });

  test('the service worker shows and opens a notification', async () => {
    const sw = read('ops/sw.js');
    expect(sw, 'no push handler - a sent message would go nowhere')
      .toContain("addEventListener('push'");
    expect(sw, 'no click handler - tapping it would do nothing')
      .toContain("addEventListener('notificationclick'");
    // './' resolves against THIS worker's scope, so both fallbacks land on
    // the planner rather than whichever app sits at the repository root.
    // '/Fuel-Sales-App/' here would open the rep app on a tapped order.
    expect(sw, 'the push handler needs a scope-relative fallback url')
      .toMatch(/url:\s*d\.url \|\| '\.\/'/);
    expect(sw, 'the click handler needs a scope-relative fallback url')
      .toMatch(/data\.url\) \|\| '\.\/'/);
    // A cache name that did not move means phones keep the old worker, and
    // the old worker has no push handler at all. Pinned as a FLOOR, not an
    // exact value: push arrived in v16, so anything below that is a rollback
    // past the build that added it, while a later bump is normal and must not
    // fail this test.
    const cache = sw.match(/const CACHE = 'ops-planner-v(\d+)'/);
    expect(cache, 'no cache name found in the ops worker').not.toBeNull();
    expect(Number(cache[1]),
      'the ops cache name must never go back below the build that added push')
      .toBeGreaterThanOrEqual(16);
  });

  test('the rep app announces a new order, and only a new order', async () => {
    const rep = read('index.html');

    // Both ways an order reaches the database - saved online, and uploaded
    // later from the offline queue - must announce it.
    const calls = rep.match(/stage:\s*'new_order'/g) || [];
    expect(calls.length, 'expected the online save AND the queue sync to announce')
      .toBe(2);

    // The id may never be used to decide whether the save worked: an insert
    // that succeeds but returns no row would then be queued a second time,
    // which is a duplicate sale.
    expect(rep).toMatch(/newOrderId = \(data && data\.length && data\[0\]\.id\) \|\| null;/);
    expect(rep).toMatch(/if \(newOrderId != null\) \{/);

    // Fire and forget. A notification must never be able to throw into the
    // save path or hold up the rep's form.
    const announce = rep.slice(rep.indexOf('if (newOrderId != null) {'));
    expect(announce.slice(0, 300)).toContain('.catch(() => {})');
    expect(announce.slice(0, 300)).not.toContain('await');
  });

  test('the sender keeps the two kinds of phone apart', async () => {
    const fn = read('supabase/functions/notify-rep/index.ts');

    expect(fn, 'the new_order stage is missing').toContain('new_order');

    // Orders go only to phones that signed up in the planner.
    expect(fn).toMatch(/subQuery\.eq\("app", "ops"\)/);

    // Load updates go to everything that is NOT the planner - including the
    // rows that predate the column. `.neq('app','ops')` would silently drop
    // those, because in SQL `null <> 'ops'` is null rather than true, and a
    // rep whose phone quietly stopped buzzing is the fault nobody reports.
    expect(fn).toMatch(/subQuery\.or\("app\.is\.null,app\.neq\.ops"\)/);

    // Neither of these is news, and both can reach the function.
    expect(fn).toContain('back-entered history, not a new order');
    expect(fn).toContain('that order is cancelled');

    // Nobody is buzzed about their own typing.
    expect(fn).toContain('p.id !== callerId');
  });

  test('the sender picks exactly the people who can open the planner', async () => {
    const fn = read('supabase/functions/notify-rep/index.ts');

    // The rule has two halves and both matter: an explicit tick list wins,
    // and no list at all falls back to the role. An EMPTY list means
    // deliberately nothing, which is not the same as unset - that
    // distinction is the whole reason the column is nullable.
    expect(fn).toMatch(/p\.app_access === null \|\| p\.app_access === undefined/);
    expect(fn).toContain('appsFor(p).includes("ops")');
    expect(fn).toContain('p.active !== false');

    // The defaults must agree with the admin app's People page, or somebody
    // will be told they have the planner and never hear a thing.
    const admin = read('admin/index.html');
    const fnOps = fn.match(/ops:\s*\[([^\]]*)\]/)[1];
    for (const app of ['admin', 'dashboard', 'ops', 'sales']) {
      expect(fnOps, `ops default should include ${app}`).toContain(`"${app}"`);
    }
    expect(admin, 'the People page should still be the other half of this pair')
      .toContain('_defaultApps');
  });

  test('a date in a notification never goes near toISOString', async () => {
    const fn = read('supabase/functions/notify-rep/index.ts');
    // Harare is UTC+2, so formatting a delivery date through UTC moves it a
    // day earlier - an order for the 12th announcing itself as the 11th.
    // The timestamp stamps (last_sent_at, expired_at) are a different thing
    // and are allowed.
    const dayMonth = fn.slice(fn.indexOf('const dayMonth'), fn.indexOf('// Who reaches'));
    expect(dayMonth).not.toContain('toISOString');
    expect(dayMonth, 'the date should be split as text, not parsed as a date')
      .toContain('.split("-")');
  });
});
