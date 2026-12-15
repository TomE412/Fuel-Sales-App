// The 1000-row cap, and the fact that nothing warns you about it.
//
// Supabase/PostgREST returns at most 1000 rows per request and gives NO
// signal that it truncated the answer - a short list is indistinguishable
// from a complete one. On 11 Dec 2026 the Accounts Sales tracker crossed that
// line: 1,017 sales inside its 120-day window, so 17 were invisible on screen
// while sitting perfectly safely in the database. Because the query sorted by
// payment_due ascending, the rows that fell off the end were the ones due
// furthest out - the newest credit-term orders - which is why it looked like
// a phone or signal fault and not a query fault.
//
// These tests feed each app 1,001 rows through a stub that enforces the cap
// exactly as the server does, and fail if the app ends up holding 1,000.
// A static "is the code paged?" assertion would pass against a paging loop
// that pages wrongly; counting the rows that actually arrive does not.

const { test, expect } = require('@playwright/test');
const { MAKE_DASHBOARD_LIVE } = require('./dash-live');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// A stub that behaves like the real thing in the one way that matters: it
// never hands back more than 1000 rows, and it honours .range().
const CAPPED_STUB = `
window.__requests = 0;
window.installCappedSales = function(total){
  window.__rows = [];
  for (let i = 1; i <= total; i++){
    window.__rows.push({
      id: i, sale_date: '2026-10-01', delivery_date: '2026-10-02',
      payment_due: '2026-11-01', payment_term: '14 days', followup_date: null,
      created_at: '2026-10-01T08:00:00+02:00', updated_at: '2026-10-01T08:00:00+02:00',
      customer: 'Customer ' + i, customer_id: null, location: 'Harare',
      litres: 1000, price_per_litre: 1.5, cost_price: 1.2, price_tba: false,
      fuel_type: 'Diesel', rep_name: 'Tom Eager', status: 'pending',
      paid: false, invoiced: false, notes: '', delivered_at: null,
      cost_check_at: null, cost_check_by: null, round_trip: false,
      route_url: '', route_url_at: null, route_url_by: '', distance_km: null,
      cancelled_at: null, cancelled_by: null
    });
  }
  sb.from = function(table){
    const st = { range: null };
    const api = {
      select: () => api, gte: () => api, lt: () => api, lte: () => api,
      neq: () => api, eq: () => api, order: () => api, limit: () => api,
      returns: () => api, maybeSingle: () => api,
      range: (from, to) => { st.range = [from, to]; return api; },
      then: function(res, rej){
        window.__requests++;
        let rows = (table === 'sales') ? window.__rows.slice() : [];
        // THE CAP. This is the whole point of the test.
        rows = st.range
          ? rows.slice(st.range[0], Math.min(st.range[1] + 1, st.range[0] + 1000))
          : rows.slice(0, 1000);
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      }
    };
    return api;
  };
};
`;

async function boot(page, app) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 200)); });
  await page.goto(app);
  await page.waitForTimeout(2200);
  await page.evaluate(CAPPED_STUB);
  return errs;
}

for (const app of ['/accounts/']) {
  test(`${app} Sales tracker shows every sale, not the first 1000`, async ({ page }) => {
    await boot(page, app);

    const out = await page.evaluate(async () => {
      installCappedSales(1001);
      // Keep the DOM out of it: this test is about how many rows arrive.
      renderAll = () => {};
      window.__requests = 0;
      try { await fetchData(); } catch (e) { return { threw: String(e && e.message || e) }; }
      return { held: (typeof allSales !== 'undefined' && allSales) ? allSales.length : null,
               requests: window.__requests };
    });

    expect(out.threw, 'fetchData() threw').toBeUndefined();
    expect(out.held,
      'the tracker is holding 1000 of 1001 sales - the cap is hiding sales again'
    ).toBe(1001);
    // One request cannot have returned 1001 rows, so this proves it paged
    // rather than the stub quietly handing over everything.
    expect(out.requests, 'expected more than one request').toBeGreaterThan(1);
  });
}

// /admin/ keeps its Accounts section inside a module and exports neither
// fetchData nor allSales, so the end-to-end route above cannot reach it - and
// adding an export purely so a test can see in would be scaffolding left in
// the live app. Instead: prove the paging engine itself works, then prove the
// tracker query uses it (the static test at the bottom of this file).
test('/admin/ the paging helper really walks past 1000 rows', async ({ page }) => {
  await boot(page, '/admin/');

  const out = await page.evaluate(async () => {
    installCappedSales(1001);
    window.__requests = 0;
    try {
      const rows = await perfFetchAll(() => sb.from('sales').select('*').order('id'));
      return { got: rows.length, requests: window.__requests };
    } catch (e) { return { threw: String(e && e.message || e) }; }
  });

  expect(out.threw, 'perfFetchAll threw').toBeUndefined();
  expect(out.got,
    'admin stopped at 1000 rows - its paging helper is not walking the pages'
  ).toBe(1001);
  expect(out.requests).toBeGreaterThan(1);
});

test('/admin/ the Sales tracker query goes through that helper', async () => {
  const src = read('admin/index.html');
  // The tracker is the 120-day window ordered by payment_due. If this ever
  // stops being a perfFetchAll call, the 17-hidden-sales bug is back.
  const at = src.indexOf(".order('payment_due',{ascending:true})");
  expect(at, 'could not find the admin Sales tracker query').toBeGreaterThan(-1);
  // Look back over the query that leads into that sort.
  const query = src.slice(Math.max(0, at - 1400), at);
  expect(query,
    'the admin Sales tracker is not paged - it will hide sales past 1000'
  ).toContain('perfFetchAll');
  expect(src.slice(at, at + 200),
    'the admin tracker sorts on payment_due with no unique tie-breaker'
  ).toContain(".order('id'");
});

test('/dashboard/ the wall board loads every sale, not the first 1000', async ({ page }) => {
  await boot(page, '/dashboard/');

  // The dashboard's pollers now no-op unless the board is actually live,
  // so the harness has to say so before driving fetchData() by hand.
  await page.evaluate(MAKE_DASHBOARD_LIVE);

  const out = await page.evaluate(async () => {
    installCappedSales(1001);
    resetSync();
    renderAll = () => {};
    loadFleet = async () => {};
    loadCachedData = () => {};
    window.__requests = 0;
    try { await fetchData(); } catch (e) { return { threw: String(e && e.message || e) }; }
    return { held: (typeof allSales !== 'undefined' && allSales) ? allSales.length : null,
             requests: window.__requests };
  });

  expect(out.threw, 'fetchData() threw').toBeUndefined();
  expect(out.held,
    'the wall board is holding 1000 of 1001 sales - a load could vanish off it'
  ).toBe(1001);
  expect(out.requests).toBeGreaterThan(1);
});

test('/ops/ the loads board holds every sale, not the first 1000', async ({ page }) => {
  await boot(page, '/ops/');

  const out = await page.evaluate(async () => {
    installCappedSales(1001);
    renderDeliveries = () => {};
    renderFleetPanel = () => {};
    window.__requests = 0;
    try { await loadSales(); } catch (e) { return { threw: String(e && e.message || e) }; }
    return { held: (typeof SALES !== 'undefined' && SALES) ? SALES.length : null,
             requests: window.__requests };
  });

  expect(out.threw, 'loadSales() threw').toBeUndefined();
  expect(out.held,
    'the ops board is holding 1000 of 1001 sales - an order could vanish off it'
  ).toBe(1001);
  expect(out.requests).toBeGreaterThan(1);
});

// A paging loop that forgets a tie-breaking sort is a quieter version of the
// same bug: offset paging over a column with repeats or nulls can show one row
// twice and skip another entirely. payment_due has both (COD sales have none).
test('every paged sales query breaks ties on a unique column', async () => {
  const targets = [
    ['accounts/index.html', /perfFetchAll\(\(\)=>sb\.from\('sales'\)[\s\S]{0,900}?\)\);/g],
    ['admin/index.html',    /perfFetchAll\(\(\)=>sb\.from\('sales'\)[\s\S]{0,900}?\)\);/g],
  ];
  for (const [file, re] of targets) {
    const src = read(file);
    const blocks = src.match(re) || [];
    expect(blocks.length, `no paged sales query found in ${file}`).toBeGreaterThan(0);
    for (const b of blocks) {
      const orders = b.match(/\.order\(/g) || [];
      if (orders.length === 0) continue;   // unordered paging is stable enough
      expect(b,
        `a paged query in ${file} sorts but has no unique tie-breaker:\n${b.slice(0, 260)}`
      ).toMatch(/\.order\('id'/);
    }
  }
});
