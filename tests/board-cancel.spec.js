// Cancelling an order from the delivery boards.
//
// Until now a load could only ever move forwards, so one the customer had
// stood down had to be ticked delivered - a lie that flows into every
// total - or left on the wall for ever.
//
// Driven through the dashboard copy, whose renderAll, allSales, ASSIGN and
// cancelOrder are all at top level. The admin Overview runs the same code
// inside the OverviewApp IIFE where its state is private and cannot be
// reached from a test, so the shared logic is pinned down here; admin's own
// spec only checks that the button is wired to OverviewApp.cancelOrder.
//
// The thing most of these tests exist for: ROW-LEVEL SECURITY REFUSES A
// WRITE BY CHANGING ZERO ROWS AND REPORTING NO ERROR. Without .select() on
// the update, a refusal is indistinguishable from success, and the board
// would announce an order cancelled while the database quietly kept it.

const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

const day = n => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
};
// A real timestamp n days back, for the 7-day strip window.
const stamp = n => new Date(Date.now() - n * 86400000).toISOString();

const HELPERS = `
  window.__ops = [];        // every write the page attempted
  window.__refuseSale = false;   // RLS refusal on sales: 0 rows, no error
  window.__refuseRig  = false;   // RLS refusal on the assignment delete
  window.__reloads = 0;

  window.stubSb = function(){
    // sb is a const in this app, so the table accessor is replaced rather
    // than the client.
    sb.from = function(table){
      function res(refused, rows){
        return Promise.resolve(refused
          ? { data: [], error: null }
          : { data: rows, error: null });
      }
      if (table === 'sales') {
        return {
          update: function(patch){
            return { eq: function(_c, id){ return { select: function(){
              window.__ops.push({ table: 'sales', kind: 'update', patch: patch, id: String(id) });
              return res(window.__refuseSale, [{ id: id }]);
            } }; } };
          },
          delete: function(){
            return { eq: function(_c, id){ return { select: function(){
              window.__ops.push({ table: 'sales', kind: 'delete', id: String(id) });
              return res(false, [{ id: id }]);
            } }; } };
          }
        };
      }
      if (table === 'delivery_assignment') {
        return {
          delete: function(){
            return { eq: function(_c, id){ return { select: function(){
              window.__ops.push({ table: 'delivery_assignment', kind: 'delete', id: String(id) });
              return res(window.__refuseRig, [{ sale_id: id }]);
            } }; } };
          }
        };
      }
      return { select: function(){ return Promise.resolve({ data: [], error: null }); } };
    };
    // The board refreshes itself after a successful write. Re-render from
    // what is already in memory rather than going to the network.
    fetchData = async function(){ window.__reloads++; renderAll(); };
  };

  window.setUp = function(rows, assign){
    allSales = rows;
    ASSIGN = assign || {};
    FLEET = { vehicles: [{ id: 7, fleet_no: 'SH 4' }], drivers: [], trailers: [],
              pumps: [], contractors: [] };
    DASH_WHO = 'Munya';
    isFirstLoad = true;    // no NEW pills, no chime
    window.__ops = [];
    stubSb();
    renderAll();
  };

  window.rowsIn = function(sel){
    return [...document.querySelectorAll(sel)].map(r => ({
      name: (r.querySelector('.order-name')||{}).textContent || '',
      meta: (r.querySelector('.order-meta')||{}).textContent || '',
      hasX: !!r.querySelector('.cancel-x'),
      hasDeliver: !!r.querySelector('.deliver-btn'),
      btns: [...r.querySelectorAll('button')].map(b => b.textContent.trim()),
    }));
  };
`;

// One pending load with a truck on it, one pending without, one delivered,
// one cancelled two days ago, one cancelled three weeks ago.
const FIXTURE = () => ([
  { id: 1, customer: 'Khaya Cement', litres: 40000, deliveryDate: day(1), date: day(-2),
    rep: 'Tom Eager', location: 'Goromonzi', status: 'pending', cancelled_at: null, cancelled_by: '' },
  { id: 2, customer: 'Grainco', litres: 20000, deliveryDate: day(2), date: day(-1),
    rep: 'Tom Eager', location: 'Kadoma', status: 'pending', cancelled_at: null, cancelled_by: '' },
  { id: 3, customer: 'Ticked Off', litres: 9000, deliveryDate: day(-1), date: day(-5),
    rep: 'Niel Martin', location: 'Beatrice', status: 'delivered', cancelled_at: null, cancelled_by: '' },
  { id: 4, customer: 'Stood Down', litres: 7000, deliveryDate: day(3), date: day(-3),
    rep: 'Tom Eager CW', location: 'Ruwa', status: 'cancelled',
    cancelled_at: stamp(2), cancelled_by: 'Munya' },
  { id: 5, customer: 'Ancient History', litres: 5000, deliveryDate: day(-20), date: day(-30),
    rep: 'Tom Eager', location: 'Mutare', status: 'cancelled',
    cancelled_at: stamp(21), cancelled_by: 'Munya' },
].map(s => ({ ...s, delivered: s.status === 'delivered', fuelType: 'Diesel',
              notes: '', rep_name: s.rep, invoiced: false, paid: false })));

async function boot(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/dashboard/');
  await page.waitForTimeout(2300);
  await page.evaluate(HELPERS);
  return errs;
}

function dialogs(page, seen){
  page.on('dialog', async d => {
    seen.push({ type: d.type(), text: d.message() });
    if (d.type() === 'confirm') await d.accept(); else await d.dismiss();
  });
}

test('the cancel cross is on every outstanding row and on no other', async ({ page }) => {
  const errs = await boot(page);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);

  const out = await page.evaluate(`({
    due: rowsIn('#week-list .order-row'),
    done: rowsIn('#delivered-list .order-row'),
  })`);

  // Both pending loads carry it, beside Mark delivered.
  expect(out.due.length).toBe(2);
  out.due.forEach(r => {
    expect(r.hasX).toBe(true);
    expect(r.hasDeliver).toBe(true);
  });

  // The delivered row and the cancelled row must not offer it: one is
  // already done, the other is already cancelled.
  out.done.forEach(r => expect(r.hasX).toBe(false));
  expect(realErrors(errs)).toEqual([]);
});

test('cancelling writes status cancelled with who and when, never a delete', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);
  await page.evaluate(`cancelOrder(2)`);
  await page.waitForTimeout(400);

  const ops = await page.evaluate('window.__ops');
  expect(ops.length).toBe(1);
  expect(ops[0].table).toBe('sales');
  expect(ops[0].kind).toBe('update');            // the whole point
  expect(ops[0].patch.status).toBe('cancelled');
  expect(ops[0].patch.cancelled_by).toBe('Munya');
  expect(typeof ops[0].patch.cancelled_at).toBe('string');

  // The question named the customer and the litres, so whoever is
  // cancelling can see they have the right row.
  expect(seen[0].type).toBe('confirm');
  expect(seen[0].text).toContain('Grainco');
  expect(seen[0].text).toContain('20,000 L');
  expect(seen[0].text).toContain('put back');
  expect(realErrors(errs)).toEqual([]);
});

test('a refused cancel says so instead of claiming success', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {}); window.__refuseSale = true;`);
  await page.evaluate(`cancelOrder(2)`);
  await page.waitForTimeout(400);

  const alertMsg = seen.find(d => d.type === 'alert');
  expect(alertMsg).toBeTruthy();
  expect(alertMsg.text).toContain('NOT cancelled');
  expect(alertMsg.text).toContain('permission');
  // And it did NOT go on to reload as though it had worked.
  expect(await page.evaluate('window.__reloads')).toBe(0);
  expect(realErrors(errs)).toEqual([]);
});

test('cancelling a load that has a truck on it releases the truck', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(
    `setUp(${JSON.stringify(FIXTURE())}, { '1': { sale_id: 1, vehicle_id: 7 } })`);
  await page.evaluate(`cancelOrder(1)`);
  await page.waitForTimeout(400);

  const ops = await page.evaluate('window.__ops');
  expect(ops.map(o => o.table + ':' + o.kind))
    .toEqual(['sales:update', 'delivery_assignment:delete']);
  expect(ops[1].id).toBe('1');

  // The confirm warned which truck was about to come free, by name.
  expect(seen[0].text).toContain('SH 4');
  expect(seen[0].text).toContain('frees it');
  // And the booking is gone from the board's own copy.
  expect(await page.evaluate(`Object.keys(ASSIGN)`)).toEqual([]);
  expect(realErrors(errs)).toEqual([]);
});

test('no truck booked means no assignment delete is attempted', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);
  await page.evaluate(`cancelOrder(2)`);
  await page.waitForTimeout(400);

  // A delete matching no row is not a refusal - there was simply nothing to
  // release - so the call is never made and nobody is warned about nothing.
  const ops = await page.evaluate('window.__ops');
  expect(ops.filter(o => o.table === 'delivery_assignment')).toEqual([]);
  expect(seen.filter(d => d.type === 'alert')).toEqual([]);
  expect(seen[0].text).not.toContain('frees it');
  expect(realErrors(errs)).toEqual([]);
});

test('a truck that cannot be released is reported, and the cancel still stands', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(
    `setUp(${JSON.stringify(FIXTURE())}, { '1': { sale_id: 1, vehicle_id: 7 } });` +
    `window.__refuseRig = true;`);
  await page.evaluate(`cancelOrder(1)`);
  await page.waitForTimeout(400);

  const alertMsg = seen.find(d => d.type === 'alert');
  expect(alertMsg).toBeTruthy();
  expect(alertMsg.text).toContain('IS cancelled');
  expect(alertMsg.text).toContain('SH 4');
  expect(alertMsg.text).toContain('by hand');
  // The order was still cancelled, so the board must have refreshed.
  expect(await page.evaluate('window.__reloads')).toBe(1);
  expect(realErrors(errs)).toEqual([]);
});

test('declining the confirm writes nothing at all', async ({ page }) => {
  const errs = await boot(page);
  page.on('dialog', async d => await d.dismiss());
  await page.evaluate(
    `setUp(${JSON.stringify(FIXTURE())}, { '1': { sale_id: 1, vehicle_id: 7 } })`);
  await page.evaluate(`cancelOrder(1)`);
  await page.waitForTimeout(300);

  expect(await page.evaluate('window.__ops')).toEqual([]);
  expect(await page.evaluate(`Object.keys(ASSIGN)`)).toEqual(['1']);
  expect(realErrors(errs)).toEqual([]);
});

test('the Cancelled strip holds the last 7 days and says who and when', async ({ page }) => {
  const errs = await boot(page);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);

  const out = await page.evaluate(`({
    strip: !!document.querySelector('#delivered-list .strip-hd'),
    rows: rowsIn('#delivered-list .order-row.cancelled'),
  })`);

  expect(out.strip).toBe(true);
  // Two days ago is in. Three weeks ago is not.
  expect(out.rows.length).toBe(1);
  expect(out.rows[0].name).toContain('Stood Down');
  expect(out.rows[0].name).toContain('Cancelled');
  expect(out.rows[0].meta).toContain('cancelled');
  expect(out.rows[0].meta).toContain('Munya');
  expect(out.rows[0].btns.join(' ')).toContain('Put it back');
  expect(realErrors(errs)).toEqual([]);
});

test('a cancelled order with no stamp stays off the strip', async ({ page }) => {
  const errs = await boot(page);
  // What an order cancelled before these columns existed looks like.
  const rows = FIXTURE().map(s =>
    s.id === 4 ? { ...s, cancelled_at: null, cancelled_by: '' } : s);
  await page.evaluate(`setUp(${JSON.stringify(rows)}, {})`);

  const out = await page.evaluate(`({
    strip: !!document.querySelector('#delivered-list .strip-hd'),
    cancelled: rowsIn('#delivered-list .order-row.cancelled').length,
    due: rowsIn('#week-list .order-row').map(r => r.name),
  })`);

  // No stamp, no strip at all - and crucially it has NOT leaked back onto
  // the outstanding board either.
  expect(out.strip).toBe(false);
  expect(out.cancelled).toBe(0);
  expect(out.due.join(' ')).not.toContain('Stood Down');
  expect(realErrors(errs)).toEqual([]);
});

test('putting an order back clears the stamps as well as the status', async ({ page }) => {
  const errs = await boot(page);
  const seen = []; dialogs(page, seen);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);
  await page.evaluate(`uncancelOrder(4)`);
  await page.waitForTimeout(400);

  const ops = await page.evaluate('window.__ops');
  expect(ops.length).toBe(1);
  expect(ops[0].kind).toBe('update');
  expect(ops[0].patch.status).toBe('pending');
  // Left in place, the stamps would have it on the strip and the board at
  // the same time.
  expect(ops[0].patch.cancelled_at).toBe(null);
  expect(ops[0].patch.cancelled_by).toBe(null);
  expect(realErrors(errs)).toEqual([]);
});

test('a cancelled order never sets off the new-order alert', async ({ page }) => {
  const errs = await boot(page);
  await page.evaluate(`setUp(${JSON.stringify(FIXTURE())}, {})`);

  // Second pass with the alert live: a load logged and cancelled while the
  // screen was away is not news, and must not chime or be read out.
  const fired = await page.evaluate(`(() => {
    lastKnownIds = new Set(['1','2','3','5']);
    isFirstLoad = false;
    let spoke = false;
    const realSpeak = window.speechSynthesis && window.speechSynthesis.speak;
    if (window.speechSynthesis) window.speechSynthesis.speak = () => { spoke = true; };
    renderAll();
    if (window.speechSynthesis && realSpeak) window.speechSynthesis.speak = realSpeak;
    const b = document.getElementById('alert-banner');
    return { banner: !!(b && b.classList.contains('show')), spoke: spoke };
  })()`);

  expect(fired.banner).toBe(false);
  expect(fired.spoke).toBe(false);
  expect(realErrors(errs)).toEqual([]);
});

/* ---------------------------------------------------------------------
   The ops planner.

   Its loadRow is a pure function, so the cancelled presentation can be
   checked without signing in or standing up any state.
   --------------------------------------------------------------------- */

test('ops draws a cancelled load struck through, with no truck cell', async ({ page }) => {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/ops/');
  await page.waitForTimeout(2300);

  const out = await page.evaluate(`(() => {
    const s = { id: 4, customer: 'Stood Down', litres: 7000, location: 'Ruwa',
                rep_name: 'Tom Eager CW', fuel_type: 'Diesel',
                delivery_date: '2026-12-05', status: 'cancelled',
                cancelled_at: new Date().toISOString(), cancelled_by: 'Munya' };
    const t0 = new Date().setHours(0,0,0,0);
    const box = document.createElement('div');

    box.innerHTML = loadRow(s, t0, false, true);
    const canc = {
      struck: !!box.querySelector('.order-name.struck'),
      pill:   (box.querySelector('.p-canc') || {}).textContent || '',
      meta:   (box.querySelector('.order-meta') || {}).textContent || '',
      rigCell:  !!box.querySelector('.ord-rig'),
      deliver:  !!box.querySelector('.deliver-btn'),
      x:        !!box.querySelector('.cancel-x'),
      btns:   [...box.querySelectorAll('button')].map(b => b.textContent.trim()),
    };

    box.innerHTML = loadRow({ ...s, status: 'pending', cancelled_at: null }, t0, false);
    const due = {
      struck:  !!box.querySelector('.order-name.struck'),
      deliver: !!box.querySelector('.deliver-btn'),
      x:       !!box.querySelector('.cancel-x'),
      sep:     !!box.querySelector('.ord-sep'),
      rigCell: !!box.querySelector('.ord-rig'),
    };
    return { canc, due, hasFns: typeof cancelOrder === 'function' &&
                               typeof uncancelOrder === 'function' };
  })()`);

  // A cancelled load: struck through, labelled, attributed, and with no
  // invitation to put a truck on it or tick it delivered.
  expect(out.canc.struck).toBe(true);
  expect(out.canc.pill).toContain('Cancelled');
  expect(out.canc.meta).toContain('cancelled');
  expect(out.canc.meta).toContain('Munya');
  expect(out.canc.rigCell).toBe(false);
  expect(out.canc.deliver).toBe(false);
  expect(out.canc.x).toBe(false);
  expect(out.canc.btns.join(' ')).toContain('Put it back');

  // An outstanding load: unchanged, plus the cross behind its divider.
  expect(out.due.struck).toBe(false);
  expect(out.due.deliver).toBe(true);
  expect(out.due.x).toBe(true);
  expect(out.due.sep).toBe(true);
  expect(out.due.rigCell).toBe(true);

  expect(out.hasFns).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('ops keeps cancelled loads out of SALES entirely', async ({ page }) => {
  const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/ops/');
  await page.waitForTimeout(2300);

  // The route builder and the map's "where is a truck heading" labels read
  // SALES directly. A cancelled load reaching either would put a load
  // nobody is doing onto the map, so both guard on status.
  const src = await page.evaluate(`document.documentElement.innerHTML`);
  expect(src).toContain("s.status!=='delivered' && s.status!=='cancelled'");
  expect(src).toContain("s.status==='delivered'||s.status==='cancelled'");
  // And the query itself still excludes them, which is what keeps every
  // other consumer of SALES safe without auditing each one.
  expect(src).toContain(".neq('status','cancelled')");
  expect(realErrors(errs)).toEqual([]);
});

/* ---------------------------------------------------------------------
   The admin app.

   Both modules are IIFEs that run at parse time, so what they export can
   be checked before anybody signs in - which is as far as a test can get
   here without credentials, because their state is private.
   --------------------------------------------------------------------- */

test('admin exposes cancel on the Overview board and the Sales tab', async ({ page }) => {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/admin/');
  await page.waitForTimeout(2300);

  const out = await page.evaluate(`({
    overviewCancel:   typeof OverviewApp.cancelOrder   === 'function',
    overviewUncancel: typeof OverviewApp.uncancelOrder === 'function',
    salesCancel:      typeof SalesApp.cancelSale       === 'function',
    salesUncancel:    typeof SalesApp.uncancelSale     === 'function',
    salesPurge:       typeof SalesApp.deleteSaleForever === 'function',
  })`);

  expect(out.overviewCancel).toBe(true);
  expect(out.overviewUncancel).toBe(true);
  expect(out.salesCancel).toBe(true);
  expect(out.salesUncancel).toBe(true);
  // The hard delete still exists, but under its real name now.
  expect(out.salesPurge).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('the admin Sales tab no longer calls a delete "cancel"', async ({ page }) => {
  await page.goto('/admin/');
  await page.waitForTimeout(2300);
  const src = await page.evaluate(`document.documentElement.innerHTML`);

  // The button that used to read "Delete sale" while calling cancelSale -
  // a hard DELETE that the database refused for every role but admin, and
  // refused silently.
  expect(src).not.toContain('>🗑 Delete sale<');
  expect(src).toContain('✗ Cancel order');
  expect(src).toContain('↩ Put this order back');
  // Permanent deletion is still offered, labelled as such and to admins only.
  expect(src).toContain('Delete permanently (admin)');
  expect(src).toContain("currentProfile.role === 'admin'");
});
