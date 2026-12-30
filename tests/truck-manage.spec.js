// Adding and retiring a truck — Logistics > Drivers, admin app.
//
// Remove retires (active=false) and never deletes: delivery_assignment
// .vehicle_id records which truck ran every past load. It also has to warn
// when the truck is still on an undelivered load, because admin, ops and the
// TV board all read vehicles with active=true — retiring one mid-load leaves
// that load showing no truck at all.
//
// Driven through a stubbed sb, so no real truck is ever touched.

const { test, expect } = require('@playwright/test');

const FIXTURE = {
  drivers: [
    { id: 'd1', full_name: 'Masden Majoni',   phone: '0772910076', id_number: '58-00699M26', active: true },
    { id: 'd2', full_name: 'Phillip Rateiwa', phone: '0772729883', id_number: '80-024604P42', active: true },
  ],
  vehicles: [
    { id: 'v1', fleet_no: 'SH03', reg_no: 'AFJ 2570', model: 'VOLVO',  capacity_litres: 40000,
      needs_pump: true,  default_trip_type: 'collection', default_driver_id: 'd1', default_trailer_id: 't1', active: true },
    { id: 'v2', fleet_no: 'SR04', reg_no: 'AEG 8887', model: 'SCANIA', capacity_litres: 18000,
      needs_pump: false, default_trip_type: 'delivery',   default_driver_id: null, default_trailer_id: null, active: true },
    { id: 'v9', fleet_no: 'SR03', reg_no: 'ACE 3087', model: 'SCANIA', capacity_litres: null,
      needs_pump: false, default_trip_type: 'delivery',   default_driver_id: null, default_trailer_id: null, active: false },
  ],
  trailers: [{ id: 't1', trailer_no: 'ST03', reg_no: 'AFJ 2731', active: true }],
  // SH03 is still out on one load that has not been delivered.
  delivery_assignment: [{ sale_id: 4108, vehicle_id: 'v1' }],
};

const STUB = `
window.__writes = [];
window.__inserts = [];
window.__confirms = [];
window.__confirmAnswer = true;
window.confirm = function(m){ window.__confirms.push(m); return window.__confirmAnswer; };
window.__fixture = ${JSON.stringify(FIXTURE)};
window.__mkSb = function(){
  function chain(table){
    const st = { table, patch: null, kind: 'read', where: [] };
    const o = {
      select(){ return o; },
      eq(c, v){ st.where.push([c, v]); return o; },
      is(c, v){ st.where.push([c, v]); return o; },
      order(){ return o; },
      update(p){ st.kind = 'update'; st.patch = p; return o; },
      insert(p){ st.kind = 'insert'; st.patch = p; return o; },
      then(res){
        if (st.kind === 'update'){
          window.__writes.push({ table: st.table, patch: st.patch });
          return Promise.resolve({ data: [{ id: 'ok' }], error: null }).then(res);
        }
        if (st.kind === 'insert'){
          window.__inserts.push({ table: st.table, row: st.patch });
          return Promise.resolve({ data: [{ id: 'new' }], error: null }).then(res);
        }
        const rows = (window.__fixture[st.table] || []).filter(r =>
          st.where.every(([c, v]) => (c === 'id' ? r.id === v
            : (r[c] === undefined ? null : r[c]) === v)));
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

test('truck cards show the detail, the crew, and a Remove button', async ({ page }) => {
  const errs = await boot(page);
  expect(await page.locator('#trk-list .drv').count()).toBe(2);       // the retired one is not a card
  expect(await page.locator('#trk-list .drv-rm').count()).toBe(2);
  const first = page.locator('#trk-list .drv').first();
  await expect(first.locator('.drv-name')).toHaveText('SH03 — AFJ 2570');
  await expect(first.locator('.trk-meta')).toContainText('VOLVO');
  await expect(first.locator('.trk-meta')).toContainText('40,000 litres');
  await expect(first.locator('.trk-meta')).toContainText('needs a pump unit');
  await expect(first.locator('.trk-sub')).toContainText('Masden Majoni');
  await expect(first.locator('.trk-sub')).toContainText('ST03');
  // a truck with no crew says so rather than showing a blank
  await expect(page.locator('#trk-list .drv').nth(1).locator('.trk-sub')).toContainText('— none —');
  expect(errs).toEqual([]);
});

test('retired trucks are counted, hidden, and can be brought back', async ({ page }) => {
  const errs = await boot(page);
  await expect(page.locator('#trk-pastbar')).toContainText('Show past trucks (1)');
  await expect(page.locator('#trk-pastbar')).not.toContainText('SR03');
  await page.evaluate(() => LogisticsApp.togglePastTrucks(true));
  await expect(page.locator('#trk-pastbar')).toContainText('No longer in the fleet');
  await expect(page.locator('#trk-pastbar .drv-pastrow')).toContainText('SR03 — ACE 3087');
  const out = await page.evaluate(async () => {
    window.__writes = []; window.__confirms = []; window.__confirmAnswer = true;
    await LogisticsApp.restoreTruck('v9');
    return { writes: window.__writes, confirms: window.__confirms };
  });
  expect(out.confirms[0]).toContain('SR03');
  expect(out.writes).toEqual([{ table: 'vehicles', patch: { active: true } }]);
  expect(errs).toEqual([]);
});

test('removing a truck warns about the undelivered load and the stranded driver', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__writes = []; window.__confirms = []; window.__confirmAnswer = true;
    await LogisticsApp.removeTruck('v1');          // SH03: has a driver AND a live load
    return { writes: window.__writes, confirms: window.__confirms };
  });
  expect(out.confirms[0]).toContain('SH03');
  expect(out.confirms[0]).toContain('Masden Majoni is left with no truck');
  expect(out.confirms[0]).toContain('1 load');
  expect(out.confirms[0]).toContain('not been delivered');
  // Retired, and the standing crew taken off with it — one write, not three.
  expect(out.writes).toEqual([{ table: 'vehicles',
    patch: { active: false, default_driver_id: null, default_trailer_id: null } }]);
  expect(errs).toEqual([]);
});

test('a truck with no live load and no driver is retired without those warnings', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__writes = []; window.__confirms = []; window.__confirmAnswer = true;
    await LogisticsApp.removeTruck('v2');          // SR04: nothing on it
    return { writes: window.__writes, confirms: window.__confirms };
  });
  expect(out.confirms[0]).toContain('SR04');
  expect(out.confirms[0]).not.toContain('not been delivered');
  expect(out.confirms[0]).not.toContain('left with no truck');
  expect(out.writes.length).toBe(1);
  expect(errs).toEqual([]);
});

test('saying no to the confirm leaves the fleet alone', async ({ page }) => {
  const errs = await boot(page);
  const writes = await page.evaluate(async () => {
    window.__writes = []; window.__confirmAnswer = false;
    await LogisticsApp.removeTruck('v1');
    return window.__writes;
  });
  expect(writes).toEqual([]);
  expect(await page.locator('#trk-list .drv').count()).toBe(2);
  expect(errs).toEqual([]);
});

test('the fleet number sets what the truck is used for', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(() => {
    LogisticsApp.openAddTruck();
    const f = document.getElementById('nt-fleet'), t = document.getElementById('nt-trip');
    const atOpen = t.value;
    f.value = 'SH09'; LogisticsApp.truckFleetTyped(); const horse = t.value;
    f.value = 'SR07'; LogisticsApp.truckFleetTyped(); const rigid = t.value;
    f.value = 'XX1';  LogisticsApp.truckFleetTyped(); const unknown = t.value;
    return { atOpen, horse, rigid, unknown };
  });
  expect(out.atOpen).toBe('delivery');
  expect(out.horse).toBe('collection');
  expect(out.rigid).toBe('delivery');
  expect(out.unknown).toBe('delivery');   // an unrecognised prefix is left as it was
  expect(errs).toEqual([]);
});

test('a new truck is saved with everything the fleet screens read', async ({ page }) => {
  const errs = await boot(page);
  const inserts = await page.evaluate(async () => {
    window.__inserts = [];
    LogisticsApp.openAddTruck();
    document.getElementById('nt-fleet').value = 'sh09';   // typed in lower case
    document.getElementById('nt-reg').value   = 'AGL 5000';
    document.getElementById('nt-model').value = 'VOLVO';
    document.getElementById('nt-cap').value   = '40000';
    document.getElementById('nt-pump').checked = true;
    LogisticsApp.truckFleetTyped();
    await LogisticsApp.saveNewTruck();
    return window.__inserts;
  });
  expect(inserts.length).toBe(1);
  expect(inserts[0].table).toBe('vehicles');
  expect(inserts[0].row).toEqual({
    fleet_no: 'SH09', reg_no: 'AGL 5000', model: 'VOLVO',
    capacity_litres: 40000, needs_pump: true,
    default_trip_type: 'collection', active: true,
  });
  expect(errs).toEqual([]);
});

test('reusing a retired fleet number is caught before it reaches the database', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__inserts = [];
    LogisticsApp.openAddTruck();
    document.getElementById('nt-fleet').value = 'SR03';   // the retired truck
    await LogisticsApp.saveNewTruck();
    return { inserts: window.__inserts, err: document.getElementById('nt-err').textContent };
  });
  expect(out.inserts).toEqual([]);
  expect(out.err).toContain('past truck');
  expect(out.err).toContain('bring it back');
  expect(errs).toEqual([]);
});

test('a truck with no fleet number is refused', async ({ page }) => {
  const errs = await boot(page);
  const out = await page.evaluate(async () => {
    window.__inserts = [];
    LogisticsApp.openAddTruck();
    await LogisticsApp.saveNewTruck();
    return { inserts: window.__inserts, err: document.getElementById('nt-err').textContent };
  });
  expect(out.inserts).toEqual([]);
  expect(out.err).toContain('fleet number');
  expect(errs).toEqual([]);
});
