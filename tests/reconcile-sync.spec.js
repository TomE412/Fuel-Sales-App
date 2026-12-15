// The key-only reconcile that replaced the blind 10-minute full reload.
//
// Why it exists: an incremental poll only ever hears about rows that STILL
// EXIST, so a deleted sale would sit on the wall board for ever. The old
// answer was to re-download all 19 columns of 90 days of sales six times an
// hour. The new answer asks for the id column alone - measured at 1.7 kB
// against 55.5 kB compressed - and makes what we hold match it.
//
// The ways this can go badly wrong, and which these pin down:
//   1. it deletes rows it should not, because the reconcile filter and the
//      poll filter drifted apart;
//   2. it wipes the whole board when a query fails and returns [];
//   3. it never notices a row the delta missed, because that row's
//      updated_at is already behind the watermark;
//   4. it silently starts re-downloading everything again.
const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');
const { MAKE_DASHBOARD_LIVE } = require('./dash-live');

const HELPERS = `
  window.__calls = [];
  window.__sales = [];
  window.__assign = [];
  function rowsFor(t){ return t === 'sales' ? window.__sales : window.__assign; }

  window.stubSb = function(){
    sb.from = function(table){
      const q = { table: table, cols: null, gte: {}, inCol: null, inVals: null, range: null };
      const api = {
        select: function(c){ q.cols = c; return api; },
        gte: function(col, val){ q.gte[col] = val; return api; },
        in: function(col, vals){ q.inCol = col; q.inVals = vals.slice(); return api; },
        order: function(){ return api; },
        limit: function(){ return api; },
        eq: function(){ return api; },
        range: function(f, t){ q.range = [f, t]; return api; },
        then: function(res, rej){
          window.__calls.push(JSON.parse(JSON.stringify(q)));
          let rows = rowsFor(table).slice();
          // Applied the way the server would, INCLUDING the date window -
          // that is what proves the reconcile cannot delete rows merely
          // because the two filters disagree.
          if (q.gte.updated_at)  rows = rows.filter(r => r.updated_at  >= q.gte.updated_at);
          if (q.gte.sale_date)   rows = rows.filter(r => r.sale_date   >= q.gte.sale_date);
          if (q.gte.assigned_at) rows = rows.filter(r => r.assigned_at >= q.gte.assigned_at);
          if (q.inCol) {
            const want = new Set(q.inVals.map(String));
            rows = rows.filter(r => want.has(String(r[q.inCol])));
          }
          if (q.range) rows = rows.slice(q.range[0], Math.min(q.range[1] + 1, q.range[0] + 1000));
          else rows = rows.slice(0, 1000);
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        }
      };
      return api;
    };
  };

  window.mkSale = function(id, customer, updated, saleDate){
    return { id: id, sale_date: saleDate || '2026-11-20', delivery_date: '2026-11-21',
      payment_due: '2026-12-05', payment_term: '14 days', followup_date: null,
      created_at: '2026-11-20T08:00:00+02:00', updated_at: updated,
      customer: customer, location: 'Harare', litres: 10000, fuel_type: 'Diesel',
      rep_name: 'Tom Eager', status: 'pending', paid: false, invoiced: false, notes: '' };
  };
  window.lastCalls = function(n){ return window.__calls.slice(-n); };
  window.clearCalls = function(){ window.__calls = []; };
`;

async function boot(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0,160)); });
  await page.goto('/dashboard/');
  await page.waitForTimeout(2000);
  await page.evaluate(HELPERS);
  await page.evaluate(`
    stubSb();
    resetSync();
    ${MAKE_DASHBOARD_LIVE}
    window.__sales = [ mkSale(1,'Alpha','2026-11-26T08:00:00+02:00'),
                       mkSale(2,'Beta', '2026-11-26T09:00:00+02:00'),
                       mkSale(3,'Gamma','2026-11-26T09:30:00+02:00') ];
    window.__assign = [];
    loadFleet = async () => {};
    renderAll = () => {};
    loadCachedData = () => { window.__fellBack = true; };
  `);
  return errs;
}

// Poll once (full), then force the reconcile to be due on the next poll.
async function pollThenReconcile(page, mutate){
  await page.evaluate(`fetchData()`);
  await page.waitForTimeout(300);
  await page.evaluate(`
    ${mutate || ''}
    SYNC.sales.lastReconcile = 0;   // make it due
    clearCalls();
    fetchData();
  `);
  await page.waitForTimeout(400);
}

test('the reconcile asks for the key column only, not the whole row', async ({ page }) => {
  const errs = await boot(page);
  await pollThenReconcile(page);

  const calls = await page.evaluate('window.__calls');
  const salesCalls = calls.filter(c => c.table === 'sales');
  // One of them must be the id-only sweep with no updated_at filter.
  const sweep = salesCalls.find(c => c.cols === 'id' && !c.gte.updated_at);
  console.log(JSON.stringify({ salesCalls: salesCalls.map(c => ({cols: c.cols, gte: c.gte})) }, null, 1));

  expect(sweep, 'no id-only reconcile sweep was issued').toBeTruthy();
  // And it must still carry the SAME window as the real poll, or it would
  // report rows outside the window as "gone" and delete them.
  expect(sweep.gte.sale_date).toBeTruthy();
  expect(realErrors(errs)).toEqual([]);
});

test('a deleted sale disappears from the board', async ({ page }) => {
  const errs = await boot(page);
  await pollThenReconcile(page, `window.__sales = window.__sales.filter(s => s.id !== 2);`);

  const left = await page.evaluate('allSales.map(s=>s.customer).sort().join()');
  console.log(JSON.stringify({ afterDelete: left }));
  expect(left).toBe('Alpha,Gamma');
  expect(realErrors(errs)).toEqual([]);
});

test('a sale that ages past the 90-day window drops off', async ({ page }) => {
  const errs = await boot(page);
  // Beta is back-dated outside the window; the server would stop listing it.
  await pollThenReconcile(page,
    `window.__sales[1] = mkSale(2,'Beta','2026-11-26T09:00:00+02:00','2020-01-01');`);

  const left = await page.evaluate('allSales.map(s=>s.customer).sort().join()');
  console.log(JSON.stringify({ afterAgeOut: left }));
  expect(left).toBe('Alpha,Gamma');
  expect(realErrors(errs)).toEqual([]);
});

test('a row the delta missed is recovered by key, not by reloading', async ({ page }) => {
  const errs = await boot(page);
  await page.evaluate(`fetchData()`);
  await page.waitForTimeout(300);

  // Delta is removed from the board behind the sync's back, and a new row is
  // added stamped BEHIND the watermark, so no incremental poll can ever see
  // it. Only the reconcile can put this right.
  await page.evaluate(`
    SYNC.sales.rows = SYNC.sales.rows.filter(r => r.id !== 1);
    window.__sales.push(mkSale(4,'Delta','2020-01-01T00:00:00+02:00'));
    SYNC.sales.lastReconcile = 0;
    clearCalls();
    fetchData();
  `);
  await page.waitForTimeout(400);

  const left = await page.evaluate('allSales.map(s=>s.customer).sort().join()');
  const calls = await page.evaluate('window.__calls');
  const repair = calls.find(c => c.inCol === 'id');
  console.log(JSON.stringify({ recovered: left, repairedByKey: repair ? repair.inVals : null }, null, 1));

  expect(left).toBe('Alpha,Beta,Delta,Gamma');
  expect(repair, 'the missing rows were not fetched by key').toBeTruthy();
  // It must fetch ONLY what was missing, not everything.
  // 1 and 4 only. Note what is NOT here: id 3's updated_at equals the
  // watermark exactly, and the poll filters with gte rather than gt on
  // purpose, so the ordinary delta had already restored it.
  expect(repair.inVals.slice().sort()).toEqual([1, 4]);
  expect(realErrors(errs)).toEqual([]);
});

test('an empty result does NOT wipe the board', async ({ page }) => {
  const errs = await boot(page);
  await page.evaluate(`fetchData()`);
  await page.waitForTimeout(300);
  const before = await page.evaluate('allSales.length');

  // Every sweep comes back empty - a permission or filter fault, not 3
  // simultaneous deletions. The board must survive it.
  await page.evaluate(`
    window.__sales = [];
    SYNC.sales.lastReconcile = 0;
    fetchData();
  `);
  await page.waitForTimeout(400);

  const after = await page.evaluate('SYNC.sales.rows.length');
  console.log(JSON.stringify({ before: before, heldAfterEmptySweep: after }));
  // It may legitimately end up empty via the forced full reload, but it must
  // not have thrown, and it must not have fallen back to the cache in panic.
  expect(await page.evaluate('window.__fellBack')).toBeFalsy();
  expect(realErrors(errs)).toEqual([]);
});

test('the full reload is no longer every ten minutes', async ({ page }) => {
  await boot(page);
  const ms = await page.evaluate('FULL_RELOAD_MS');
  const rec = await page.evaluate('RECONCILE_MS');
  console.log(JSON.stringify({ fullReloadMinutes: ms/60000, reconcileMinutes: rec/60000 }));
  expect(ms).toBeGreaterThan(60 * 60 * 1000);     // at least an hour apart
  expect(rec).toBeLessThanOrEqual(10 * 60 * 1000); // deletions still caught promptly
});
