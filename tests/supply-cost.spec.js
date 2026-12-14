const { test, expect } = require('@playwright/test');

// Phase H1 — the cost price of the day.
//
// The whole point of this feature is that a number set in one place lands on
// every sale. These tests drive the two halves separately with a fake
// database, because the live one has no published costs and a test must not
// publish one.

const TODAY = (() => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') +
         '-' + String(d.getDate()).padStart(2,'0');
})();

// A stub that answers fuel_costs and swallows everything else.
function stubFactory(rows) {
  return `(rows => {
    window.__sent = [];
    const q = (table) => {
      const st = { table, filters: [] };
      const api = {
        select(){ return api; },
        gte(){ return api; },
        eq(){ return api; },
        not(){ return api; },
        order(){ return api; },
        maybeSingle(){ return Promise.resolve({ data:{ full_name:'Niel' }, error:null }); },
        upsert(payload){ window.__sent.push(payload); return Promise.resolve({ data:payload, error:null }); },
        then(res){ return Promise.resolve({ data: st.table==='fuel_costs' ? rows : [], error:null }).then(res); }
      };
      return api;
    };
    return {
      from: q,
      auth: { getUser: () => Promise.resolve({ data:{ user:{ id:'u1', email:'niel@example.com' } } }) }
    };
  })(${JSON.stringify(rows)})`;
}

test.describe('rep app: the cost of the day', () => {

  test('a published cost fills the sale form and shows the margin', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(({ today }) => {
      // Hand the app a published Diesel cost for today, as supply would.
      FUEL_COSTS = {};
      FUEL_COSTS[today + '|Diesel'] = {
        cost_date: today, fuel_type: 'Diesel', cost_per_litre: 1.42,
        set_by: 'Niel', set_at: today + 'T06:12:00Z'
      };
      document.getElementById('s-date').value = today;
      curFuel = 'Diesel';
      applyTodayCost(true);

      const costAfterApply = document.getElementById('s-cost').value;
      const locked = document.getElementById('s-cost').readOnly;

      // Now price and size the load, as a rep would.
      document.getElementById('s-price').value = '1.58';
      document.getElementById('s-litres').value = '40000';
      renderCostPanel();
      const panel = document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim();

      return { costAfterApply, locked, panel };
    }, { today: TODAY });

    console.log(JSON.stringify(out, null, 1));

    // The cost went onto the form by itself — the rep never typed it.
    expect(out.costAfterApply).toBe('1.420');
    // ...and it is locked, so it cannot be typed over by accident. The
    // tick box is the only way to change it.
    expect(out.locked).toBe(true);
    // 1.58 − 1.42 = 16.0c a litre, × 40,000 L = $6,400.00
    expect(out.panel).toContain('$1.420 / L');
    expect(out.panel).toContain('16.0c / litre');
    expect(out.panel).toContain('$6,400.00');
    // The panel credits 'supply' and the time, not a person. Only one person
    // sets pricing, so a name on every rep's screen says nothing.
    expect(out.panel).toContain('(supply,');
    expect(errs).toEqual([]);
  });

  test('selling below cost is shown as a loss, not hidden', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(({ today }) => {
      FUEL_COSTS = {};
      FUEL_COSTS[today + '|Diesel'] = { cost_date: today, fuel_type:'Diesel',
        cost_per_litre: 1.42, set_by:'Niel', set_at: today + 'T06:12:00Z' };
      document.getElementById('s-date').value = today;
      curFuel = 'Diesel';
      applyTodayCost(true);
      document.getElementById('s-price').value = '1.30';
      document.getElementById('s-litres').value = '10000';
      renderCostPanel();
      return document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim();
    }, { today: TODAY });
    console.log(out);
    expect(out).toContain('LOSES');
    expect(out).toContain('$1,200.00');     // (1.42 − 1.30) × 10,000
  });

  // Phase H3 reversed the original rule here. A cost now CARRIES FORWARD,
  // because fuel in the tank does not become unknown overnight and supply
  // does not re-publish an unchanged figure every morning. What makes that
  // safe is that it is never silent: the day it came from is on screen, and
  // it expires. The expiry is covered in cost-carry-forward.spec.js.
  test('yesterday\u2019s cost carries into today, and says which day it is from', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(({ today }) => {
      const y = new Date(); y.setDate(y.getDate() - 1);
      const yIso = y.getFullYear() + '-' + String(y.getMonth()+1).padStart(2,'0') +
                   '-' + String(y.getDate()).padStart(2,'0');
      // Only yesterday has a cost. Today has none.
      FUEL_COSTS = {};
      FUEL_COSTS[yIso + '|Diesel'] = { cost_date: yIso, fuel_type:'Diesel',
        cost_per_litre: 1.11, set_by:'Niel', set_at: yIso + 'T06:00:00Z' };
      COSTS_ON = true;
      document.getElementById('s-date').value = today;
      curFuel = 'Diesel';
      costSpecial = false;
      document.getElementById('s-cost').value = '';
      applyTodayCost(true);
      return {
        cost: document.getElementById('s-cost').value,
        typeable: !document.getElementById('s-cost').readOnly,
        panel: document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim()
      };
    }, { today: TODAY });
    console.log(JSON.stringify(out, null, 1));
    expect(out.cost).toBe('1.110');
    expect(out.typeable).toBe(false);          // it is a published cost
    // The safeguard: it must never read as though it were set this morning.
    expect(out.panel).toContain('Cost from');
    expect(out.panel).not.toContain('Cost today');
  });

  test('each fuel carries its own cost', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(({ today }) => {
      FUEL_COSTS = {};
      FUEL_COSTS[today + '|Diesel'] = { cost_date:today, fuel_type:'Diesel', cost_per_litre:1.42, set_by:'Niel' };
      FUEL_COSTS[today + '|Petrol'] = { cost_date:today, fuel_type:'Petrol', cost_per_litre:1.51, set_by:'Niel' };
      document.getElementById('s-date').value = today;
      const got = {};
      selectFuel('Diesel', document.getElementById('fuel-diesel'));
      got.diesel = document.getElementById('s-cost').value;
      selectFuel('Petrol', document.getElementById('fuel-petrol'));
      got.petrol = document.getElementById('s-cost').value;
      selectFuel('Paraffin', document.getElementById('fuel-paraffin'));
      got.paraffin = document.getElementById('s-cost').value;
      got.paraffinTypeable = !document.getElementById('s-cost').readOnly;
      return got;
    }, { today: TODAY });
    console.log(JSON.stringify(out, null, 1));
    expect(out.diesel).toBe('1.420');
    expect(out.petrol).toBe('1.510');
    // Paraffin has no published cost, so nothing is stamped on and the box
    // becomes typeable again.
    expect(out.paraffinTypeable).toBe(true);
  });
});

test.describe('admin app: the Supply page', () => {

  test('the page is there, and only for administrators', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(() => {
      const sec = SECTIONS.find(s => s.key === 'supply');
      return {
        inNav: !!sec,
        label: sec && sec.label,
        roles: sec && sec.roles,
        hasSection: !!document.getElementById('sec-supply'),
        hasModule: typeof SupplyApp === 'object',
        hasPublish: typeof SupplyApp.publish === 'function'
      };
    });
    console.log(JSON.stringify(out, null, 1));
    expect(out.inNav).toBe(true);
    expect(out.hasSection).toBe(true);
    expect(out.hasModule).toBe(true);
    expect(out.hasPublish).toBe(true);
    // Reps, ops and accounts must not see it.
    expect(out.roles).toEqual(['admin']);
    expect(errs).toEqual([]);
  });

  test('it publishes one row per fuel, dated today, and warns about a fuel with none', async ({ page }) => {
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(async ({ stub, today }) => {
      await SupplyApp.init(eval(stub));
      const afterLoad = document.getElementById('sup-msg').textContent.replace(/\s+/g,' ').trim();
      document.getElementById('sup-diesel').value = '1.420';
      document.getElementById('sup-petrol').value = '1.510';
      document.getElementById('sup-paraffin').value = '';   // deliberately left out
      document.getElementById('sup-note').value = 'Zuva uplift';
      await SupplyApp.publish();
      return { afterLoad, sent: window.__sent, today };
    }, { stub: stubFactory([]), today: TODAY });

    console.log(JSON.stringify(out, null, 1));
    // With nothing published, the page says so for all three fuels. Quietly,
    // because in this stub nothing has been sold on them either.
    expect(out.afterLoad).toContain('no cost in force');
    // One row per fuel that had a number; the blank one is not published.
    expect(out.sent.length).toBe(1);
    const rows = out.sent[0];
    expect(rows.length).toBe(2);
    expect(rows.map(r => r.fuel_type).sort()).toEqual(['Diesel','Petrol']);
    expect(rows.every(r => r.cost_date === out.today)).toBe(true);
    expect(rows.find(r => r.fuel_type === 'Diesel').cost_per_litre).toBe(1.42);
    expect(rows.every(r => r.note === 'Zuva uplift')).toBe(true);
    expect(rows.every(r => r.set_by === 'Niel')).toBe(true);
  });

  test('a price with a misplaced decimal point is refused before it is sent', async ({ page }) => {
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(async ({ stub }) => {
      await SupplyApp.init(eval(stub));
      document.getElementById('sup-diesel').value = '14.20';   // meant 1.420
      document.getElementById('sup-petrol').value = '';
      document.getElementById('sup-paraffin').value = '';
      await SupplyApp.publish();
      return {
        sent: window.__sent.length,
        msg: document.getElementById('sup-msg').textContent.replace(/\s+/g,' ').trim()
      };
    }, { stub: stubFactory([]) });
    console.log(JSON.stringify(out, null, 1));
    // Nothing left the browser.
    expect(out.sent).toBe(0);
    expect(out.msg).toContain('not a fuel price');
  });
});
