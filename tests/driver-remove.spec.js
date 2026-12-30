// Retiring a driver — Logistics > Drivers, admin app.
//
// Removing a driver must NEVER delete the row: delivery_assignment.driver_id
// records who drove every past load. So "Remove" writes active=false, and it
// has to clear the truck's standing driver first, otherwise a live truck is
// left pointing at somebody no screen can show.
//
// Driven through a stubbed sb so no real driver is ever touched.

const { test, expect } = require('@playwright/test');

const FIXTURE = {
  drivers: [
    { id: 'd1', full_name: 'Masden Majoni',  phone: '0772910076', id_number: '58-00699M26', active: true  },
    { id: 'd2', full_name: 'Phillip Rateiwa', phone: '0772729883', id_number: '80-024604P42', active: true  },
    { id: 'd9', full_name: 'Ray Gone',        phone: '0771111111', id_number: null,           active: false },
  ],
  vehicles: [
    { id: 'v1', fleet_no: 'SH03', reg_no: 'AFJ 2570', default_driver_id: 'd1', default_trailer_id: 't1', active: true },
    { id: 'v2', fleet_no: 'SR01', reg_no: 'ACQ 3840', default_driver_id: null, default_trailer_id: null, active: true },
  ],
  trailers: [{ id: 't1', trailer_no: 'ST03', reg_no: 'AFJ 2731', active: true }],
};

// A chainable stand-in for the Supabase client. Every write is recorded so the
// test can assert not just THAT it happened but in what order.
const STUB = `
window.__writes = [];
window.__confirms = [];
window.__confirmAnswer = true;
window.confirm = function(m){ window.__confirms.push(m); return window.__confirmAnswer; };
window.__fixture = ${JSON.stringify(FIXTURE)};
window.__mkSb = function(){
  function chain(table){
    // The filters are really applied. Without that the stub hands every row
    // back whatever the query asked for, and a query like .eq('active',false)
    // silently returns the active drivers too.
    const st = { table, patch: null, isUpdate: false, where: [] };
    const o = {
      select(){ return o; },
      eq(c, v){ st.where.push([c, v]); return o; },
      is(c, v){ st.where.push([c, v]); return o; },
      order(){ return o; },
      update(p){ st.isUpdate = true; st.patch = p; return o; },
      then(res){
        if (st.isUpdate){
          window.__writes.push({ table: st.table, patch: st.patch });
          return Promise.resolve({ data: [{ id: 'ok' }], error: null }).then(res);
        }
        const rows = (window.__fixture[st.table] || []).filter(r =>
          st.where.every(([c, v]) => (c === 'id' ? r.id === v : (r[c] === undefined ? null : r[c]) === v)));
        return Promise.resolve({ data: rows, error: null }).then(res);
      },
    };
    return o;
  }
  return { from: chain };
};
`;

async function boot(page) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto('/admin/');
  await page.waitForTimeout(2400);
  await page.evaluate(STUB);
  await page.evaluate(async () => {
    LogisticsApp.__seed({ sb: window.__mkSb() });
    await LogisticsApp.loadFleet();
  });
  return errs;
}

test('every driver card carries a Remove button, and retired drivers are counted', async ({ page }) => {
  const errs = await boot(page);
  // Only the two active drivers get cards.
  expect(await page.locator('#drv-list .drv').count()).toBe(2);
  expect(await page.locator('#drv-list .drv-rm').count()).toBe(2);
  await expect(page.locator('#drv-list .drv-name').first()).toHaveText('Masden Majoni');
  // The retired one is counted but not shown.
  await expect(page.locator('#drv-pastbar')).toContainText('Show past drivers (1)');
  await expect(page.locator('#drv-pastbar')).not.toContainText('Ray Gone');
  expect(errs).toEqual([]);
});

test('the toggle reveals retired drivers with a way back', async ({ page }) => {
  const errs = await boot(page);
  // The Logistics page is not the showing section without a sign-in, so the
  // box cannot be clicked - but firing its real change event still runs the
  // same handler a click would.
  await page.evaluate(() => {
    const box = document.querySelector('#drv-pastbar input[type=checkbox]');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  });
  await expect(page.locator('#drv-pastbar')).toContainText('No longer driving');
  await expect(page.locator('#drv-pastbar .drv-pastrow')).toContainText('Ray Gone');
  expect(await page.locator('#drv-pastbar .drv-back').count()).toBe(1);
  // and it collapses again
  await page.evaluate(() => LogisticsApp.togglePast(false));
  await expect(page.locator('#drv-pastbar')).not.toContainText('Ray Gone');
  expect(errs).toEqual([]);
});

test('Remove names the truck, clears it FIRST, then retires the driver', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__writes = []; window.__confirms = []; window.__confirmAnswer = true;
    await LogisticsApp.removeDriver('d1');          // d1 is the standing driver of SH03
    return { writes: window.__writes, confirms: window.__confirms };
  });
  // The warning has to say which truck is about to be left without a driver.
  expect(out.confirms[0]).toContain('Masden Majoni');
  expect(out.confirms[0]).toContain('SH03');
  expect(out.confirms[0]).toContain('is left with no standing driver');
  // Order matters: truck cleared, then the driver retired.
  expect(out.writes.length).toBe(2);
  expect(out.writes[0]).toEqual({ table: 'vehicles', patch: { default_driver_id: null } });
  expect(out.writes[1]).toEqual({ table: 'drivers',  patch: { active: false } });
  expect(errs).toEqual([]);
});

test('a driver with no truck is retired without touching any vehicle', async ({ page }) => {
  const errs = await boot(page);
  const writes = await page.evaluate(async () => {
    window.__writes = []; window.__confirmAnswer = true;
    await LogisticsApp.removeDriver('d2');          // d2 has no standing truck
    return window.__writes;
  });
  expect(writes).toEqual([{ table: 'drivers', patch: { active: false } }]);
  expect(errs).toEqual([]);
});

test('saying no to the confirm writes nothing at all', async ({ page }) => {
  const errs = await boot(page);
  const writes = await page.evaluate(async () => {
    window.__writes = []; window.__confirmAnswer = false;
    await LogisticsApp.removeDriver('d1');
    return window.__writes;
  });
  expect(writes).toEqual([]);
  // and the card is still there
  expect(await page.locator('#drv-list .drv').count()).toBe(2);
  expect(errs).toEqual([]);
});

test('Bring back puts them on the list again', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__writes = []; window.__confirms = []; window.__confirmAnswer = true;
    await LogisticsApp.restoreDriver('d9');
    return { writes: window.__writes, confirms: window.__confirms };
  });
  expect(out.confirms[0]).toContain('Ray Gone');
  expect(out.writes).toEqual([{ table: 'drivers', patch: { active: true } }]);
  expect(errs).toEqual([]);
});
