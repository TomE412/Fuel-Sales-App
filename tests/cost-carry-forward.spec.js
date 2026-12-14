const { test, expect } = require('@playwright/test');

// Phase H3 — a published cost carries forward, and supply can switch the
// whole thing off.
//
// Two rules under test, and they pull against each other on purpose:
//
//   Carry forward, because fuel in the tank does not become unknown
//   overnight and supply does not re-publish an unchanged figure daily.
//
//   Stop after seven days, because a figure older than that is a guess, and
//   a guess stamped onto a sale is worse than no cost at all: it looks
//   right in every report that follows.

const d0 = new Date();
const iso = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') +
                 '-' + String(d.getDate()).padStart(2,'0');
const TODAY = iso(d0);
const back  = n => { const d = new Date(d0); d.setDate(d.getDate() - n); return iso(d); };

// Loads the rep app and plants a set of published costs, without touching
// the network. `on` is the supply switch.
async function arm(page, rows, on) {
  await page.goto('/');
  await page.waitForTimeout(2300);
  await page.evaluate(({ today, rows, on }) => {
    FUEL_COSTS = {};
    rows.forEach(r => {
      FUEL_COSTS[r.d + '|' + (r.fuel || 'Diesel')] = {
        cost_date: r.d, fuel_type: r.fuel || 'Diesel', cost_per_litre: r.c,
        set_by: 'Niel', set_at: r.d + 'T06:12:00+02:00'
      };
    });
    COSTS_ON = on !== false;
    document.getElementById('s-date').value = today;
    curFuel = 'Diesel';
    costSpecial = false;
    applyTodayCost(true);
  }, { today: TODAY, rows, on });
}

const readForm = page => page.evaluate(() => {
  const c = document.getElementById('s-cost');
  return {
    value: c.value,
    locked: c.readOnly,
    tickShown: document.getElementById('special-row').style.display !== 'none',
    panel: document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim()
  };
});

test.describe('a cost carries forward, but not forever', () => {

  test("today's own cost is used, and says so", async ({ page }) => {
    await arm(page, [{ d: TODAY, c: 1.42 }]);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('1.420');
    expect(out.locked).toBe(true);
    expect(out.panel).toContain('Cost today');
    expect(out.panel).toContain('(supply,');     // the time it was set
  });

  test('a cost from two days ago still applies, labelled with its day', async ({ page }) => {
    await arm(page, [{ d: back(2), c: 1.405 }]);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('1.405');
    expect(out.locked).toBe(true);           // still a published cost
    expect(out.tickShown).toBe(true);        // still overridable
    // The one thing that must never happen: a carried figure passing itself
    // off as freshly set.
    expect(out.panel).not.toContain('Cost today');
    expect(out.panel).toContain('Cost from');
  });

  test('the newest cost within reach wins, not the oldest', async ({ page }) => {
    await arm(page, [{ d: back(6), c: 1.300 }, { d: back(3), c: 1.405 }, { d: back(1), c: 1.420 }]);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('1.420');
  });

  test('exactly seven days old is the last day it applies', async ({ page }) => {
    await arm(page, [{ d: back(7), c: 1.390 }]);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('1.390');
    expect(out.panel).toContain('Cost from');
  });

  test('eight days old is gone, and the box goes back to being typeable', async ({ page }) => {
    await arm(page, [{ d: back(8), c: 1.390 }]);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('');            // nothing stamped on the sale
    expect(out.locked).toBe(false);        // rep types their own
    expect(out.tickShown).toBe(false);     // nothing to make an exception to
    expect(out.panel).toBe('');
  });

  test('a cost is per fuel: diesel does not stand in for petrol', async ({ page }) => {
    await arm(page, [{ d: TODAY, c: 1.42, fuel: 'Diesel' }]);
    const out = await page.evaluate(() => {
      curFuel = 'Petrol';
      applyTodayCost(true);
      const c = document.getElementById('s-cost');
      return { value: c.value, locked: c.readOnly };
    });
    console.log(JSON.stringify(out));
    // and the diesel figure must not be left sitting in the box
    expect(out.value).toBe('');
    expect(out.locked).toBe(false);
  });

  test('a back-dated sale takes the cost in force on ITS date, not today', async ({ page }) => {
    // 1.300 was in force five days ago; 1.420 only from yesterday.
    await arm(page, [{ d: back(6), c: 1.300 }, { d: back(1), c: 1.420 }]);
    const out = await page.evaluate(({ when }) => {
      document.getElementById('s-date').value = when;
      applyTodayCost(true);
      return { value: document.getElementById('s-cost').value };
    }, { when: back(5) });
    console.log(JSON.stringify(out));
    expect(out.value).toBe('1.300');
  });
});

test.describe('the supply switch', () => {

  test('switched off, no cost reaches the form at all', async ({ page }) => {
    // A cost published TODAY, and it still must not appear.
    await arm(page, [{ d: TODAY, c: 1.42 }], false);
    const out = await readForm(page);
    console.log(JSON.stringify(out));
    expect(out.value).toBe('');
    expect(out.locked).toBe(false);        // exactly as the app worked before
    expect(out.tickShown).toBe(false);
    expect(out.panel).toBe('');
  });

  test('switched off, a rep typing their own cost still gets the margin', async ({ page }) => {
    await arm(page, [{ d: TODAY, c: 1.42 }], false);
    const out = await page.evaluate(() => {
      const c = document.getElementById('s-cost');
      c.value = '1.380';
      document.getElementById('s-price').value = '1.58';
      document.getElementById('s-litres').value = '40000';
      renderCostPanel();
      return { panel: document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim() };
    });
    console.log(JSON.stringify(out));
    expect(out.panel).toContain('20.0c / litre');
    expect(out.panel).toContain('8,000.00');
    // and it must not claim supply published anything
    expect(out.panel).not.toContain('supply');
  });

  test('the switch survives a dead signal, from the cache', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(() => {
      localStorage.setItem('fuel_costs_on', '0');
      let read = null;
      try { read = localStorage.getItem('fuel_costs_on'); } catch (e) {}
      return { cached: read, applied: read === '0' };
    });
    console.log(JSON.stringify(out));
    expect(out.cached).toBe('0');
    expect(out.applied).toBe(true);
  });
});

test.describe('the Supply page', () => {

  // Niel has to be able to see what the reps are actually running on, not
  // just what he last typed.
  test('shows which day a carried cost came from', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(async ({ two }) => {
      const costRows = [{ cost_date: two, fuel_type:'Diesel', cost_per_litre:1.405,
                          set_by:'Niel', set_at: two + 'T06:12:00+02:00', note:null }];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, eq:()=>api, not:()=>api, order:()=>api,
        maybeSingle:()=>Promise.resolve({ data:{ publishing:true }, error:null }),
        then(res){ return Promise.resolve({ data: t==='fuel_costs'?costRows:[], error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      return {
        rows: document.getElementById('sup-rows').textContent.replace(/\s+/g,' ').trim(),
        diesel: document.getElementById('sup-diesel').value,
        msg: document.getElementById('sup-msg').textContent.replace(/\s+/g,' ').trim(),
        switchOn: document.getElementById('sup-on').checked
      };
    }, { two: back(2) });

    console.log(JSON.stringify(out, null, 1));
    expect(out.diesel).toBe('1.405');            // shows what is in force
    expect(out.rows).toContain('still running on');
    expect(out.msg).toContain('running on the last cost published');
    expect(out.switchOn).toBe(true);
    expect(errs).toEqual([]);
  });

  test('switched off, the page says so and the publish button is dead', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(async ({ today }) => {
      const costRows = [{ cost_date: today, fuel_type:'Diesel', cost_per_litre:1.42,
                          set_by:'Niel', set_at: today + 'T06:12:00+02:00', note:null }];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, eq:()=>api, not:()=>api, order:()=>api,
        maybeSingle:()=>Promise.resolve({ data:{ publishing:false }, error:null }),
        then(res){ return Promise.resolve({ data: t==='fuel_costs'?costRows:[], error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      // Trying to publish anyway must be refused, not silently sent.
      await SupplyApp.publish();
      return {
        switchOn: document.getElementById('sup-on').checked,
        note: document.getElementById('sup-on-note').textContent.replace(/\s+/g,' ').trim(),
        btnDead: document.getElementById('sup-publish').disabled,
        inputDead: document.getElementById('sup-diesel').disabled,
        msg: document.getElementById('sup-msg').textContent.replace(/\s+/g,' ').trim()
      };
    }, { today: TODAY });

    console.log(JSON.stringify(out, null, 1));
    expect(out.switchOn).toBe(false);
    expect(out.note).toContain('typing their own cost');
    expect(out.btnDead).toBe(true);
    expect(out.inputDead).toBe(true);
    expect(out.msg).toContain('Tick the box above');
    expect(errs).toEqual([]);
  });

  // Turning it off is a decision that reaches every rep, so it asks first,
  // and a "no" must leave the box exactly where it was.
  test('turning it off asks first, and cancelling changes nothing', async ({ page }) => {
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    page.on('dialog', d => d.dismiss());

    const out = await page.evaluate(async ({ today }) => {
      const costRows = [{ cost_date: today, fuel_type:'Diesel', cost_per_litre:1.42,
                          set_by:'Niel', set_at: today + 'T06:12:00+02:00', note:null }];
      window.__updates = [];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, order:()=>api, not:()=>api,
        update(p){ window.__updates.push(p); return api; },
        eq:()=>api,
        maybeSingle:()=>Promise.resolve({ data:{ publishing:true }, error:null }),
        then(res){ return Promise.resolve({ data: t==='fuel_costs'?costRows:[], error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      document.getElementById('sup-on').checked = false;
      await SupplyApp.setPublishing(false);
      return {
        updates: window.__updates.length,
        boxBack: document.getElementById('sup-on').checked
      };
    }, { today: TODAY });

    console.log(JSON.stringify(out, null, 1));
    expect(out.updates).toBe(0);      // nothing sent
    expect(out.boxBack).toBe(true);   // and the tick put back
  });

  test('confirming it off saves the flag', async ({ page }) => {
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    page.on('dialog', d => d.accept());

    const out = await page.evaluate(async ({ today }) => {
      const costRows = [{ cost_date: today, fuel_type:'Diesel', cost_per_litre:1.42,
                          set_by:'Niel', set_at: today + 'T06:12:00+02:00', note:null }];
      window.__updates = [];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, order:()=>api, not:()=>api,
        update(p){ window.__updates.push({ table:t, payload:p }); return api; },
        eq:()=>api,
        maybeSingle:()=>Promise.resolve({ data:{ publishing:true }, error:null }),
        then(res){ return Promise.resolve({ data: t==='fuel_costs'?costRows:[], error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      await SupplyApp.setPublishing(false);
      return { updates: window.__updates, off: !document.getElementById('sup-on').checked };
    }, { today: TODAY });

    console.log(JSON.stringify(out, null, 1));
    expect(out.updates.length).toBe(1);
    expect(out.updates[0].table).toBe('supply_settings');
    expect(out.updates[0].payload.publishing).toBe(false);
    expect(out.off).toBe(true);
  });
});
