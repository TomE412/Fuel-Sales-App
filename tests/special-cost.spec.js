const { test, expect } = require('@playwright/test');

// Phase H2 — a special price granted by supply over the phone.
//
// The form must not grow. The cost box that was always there arrives filled
// and locked; one tick box - the same component as "Price TBA" - unlocks it
// for the exception. These tests guard that shape as much as the figures.

const TODAY = (() => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') +
         '-' + String(d.getDate()).padStart(2,'0');
})();

async function arm(page, cost) {
  await page.goto('/');
  await page.waitForTimeout(2300);
  await page.evaluate(({ today, cost }) => {
    FUEL_COSTS = {};
    if (cost != null) {
      FUEL_COSTS[today + '|Diesel'] = {
        cost_date: today, fuel_type: 'Diesel', cost_per_litre: cost,
        set_by: 'Niel', set_at: today + 'T06:12:00+02:00'
      };
    }
    document.getElementById('s-date').value = today;
    curFuel = 'Diesel';
    costSpecial = false;
    applyTodayCost(true);
  }, { today: TODAY, cost });
}

test.describe('the sale form keeps its shape', () => {

  test('the published cost fills the box that was already there, locked', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await arm(page, 1.42);

    const out = await page.evaluate(() => {
      document.getElementById('s-price').value = '1.58';
      document.getElementById('s-litres').value = '40000';
      renderCostPanel();
      const c = document.getElementById('s-cost');
      return {
        value: c.value,
        locked: c.readOnly,
        visible: c.style.display !== 'none',
        tickShown: document.getElementById('special-row').style.display !== 'none',
        ticked: document.getElementById('special-box').classList.contains('on'),
        panel: document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim(),
        // Nothing new may appear on the form beyond the one tick box.
        extraInputs: document.querySelectorAll('#s-cost-by').length
      };
    });
    console.log(JSON.stringify(out, null, 1));

    expect(out.value).toBe('1.420');
    expect(out.locked).toBe(true);        // filled by supply, not typed over
    expect(out.visible).toBe(true);       // the box stays where it always was
    expect(out.tickShown).toBe(true);
    expect(out.ticked).toBe(false);
    expect(out.extraInputs).toBe(0);      // no "who agreed it" box
    expect(out.panel).toContain('$1.420 / L');
    expect(out.panel).toContain('(supply, 06:12)');
    expect(out.panel).toContain('16.0c / litre');
    expect(out.panel).toContain('$6,400.00');
    expect(errs).toEqual([]);
  });

  test('no published cost means no tick box and the old typeable field', async ({ page }) => {
    await arm(page, null);
    const out = await page.evaluate(() => ({
      value: document.getElementById('s-cost').value,
      locked: document.getElementById('s-cost').readOnly,
      tickShown: document.getElementById('special-row').style.display !== 'none',
      panel: document.getElementById('cost-panel').textContent.trim()
    }));
    console.log(JSON.stringify(out, null, 1));
    // With nothing published there is nothing to make an exception to, so the
    // tick box is not offered at all and the form looks exactly as it did.
    expect(out.value).toBe('');
    expect(out.locked).toBe(false);
    expect(out.tickShown).toBe(false);
    expect(out.panel).toBe('');
  });

  test('ticking unlocks the box and recalculates off the special', async ({ page }) => {
    await arm(page, 1.42);
    const out = await page.evaluate(() => {
      document.getElementById('s-price').value = '1.58';
      document.getElementById('s-litres').value = '40000';
      toggleSpecial();
      const prefilled = document.getElementById('s-cost').value;
      document.getElementById('s-cost').value = '1.380';
      renderCostPanel();
      return {
        prefilled,
        locked: document.getElementById('s-cost').readOnly,
        ticked: document.getElementById('special-box').classList.contains('on'),
        panel: document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim()
      };
    });
    console.log(JSON.stringify(out, null, 1));
    expect(out.prefilled).toBe('1.420');   // starts from published; type the difference
    expect(out.locked).toBe(false);
    expect(out.ticked).toBe(true);
    expect(out.panel).toContain('Special price');
    expect(out.panel).toContain('$1.380 / L');
    expect(out.panel).toContain('Supply published');
    expect(out.panel).toContain('$1.420 / L');
    expect(out.panel).toContain('20.0c / litre');   // 1.58 − 1.38
    expect(out.panel).toContain('$8,000.00');
  });

  test('unticking puts the published cost straight back', async ({ page }) => {
    await arm(page, 1.42);
    const out = await page.evaluate(() => {
      toggleSpecial();
      document.getElementById('s-cost').value = '1.380';
      toggleSpecial();
      return {
        flag: costSpecial,
        value: document.getElementById('s-cost').value,
        locked: document.getElementById('s-cost').readOnly,
        ticked: document.getElementById('special-box').classList.contains('on')
      };
    });
    console.log(JSON.stringify(out, null, 1));
    expect(out.flag).toBe(false);
    expect(out.value).toBe('1.420');
    expect(out.locked).toBe(true);
    expect(out.ticked).toBe(false);
  });

  test('selling below cost still reads as a loss', async ({ page }) => {
    await arm(page, 1.42);
    const out = await page.evaluate(() => {
      document.getElementById('s-price').value = '1.30';
      document.getElementById('s-litres').value = '10000';
      renderCostPanel();
      return document.getElementById('cost-panel').textContent.replace(/\s+/g,' ').trim();
    });
    console.log(out);
    expect(out).toContain('LOSES');
    expect(out).toContain('$1,200.00');
  });

  test('changing the fuel drops the special rather than carrying it across', async ({ page }) => {
    await arm(page, 1.42);
    const out = await page.evaluate(({ today }) => {
      FUEL_COSTS[today + '|Petrol'] = { cost_date: today, fuel_type:'Petrol',
        cost_per_litre: 1.51, set_by:'Niel', set_at: today + 'T06:12:00+02:00' };
      toggleSpecial();
      document.getElementById('s-cost').value = '1.380';
      selectFuel('Petrol', document.getElementById('fuel-petrol'));
      return {
        flag: costSpecial,
        value: document.getElementById('s-cost').value,
        ticked: document.getElementById('special-box').classList.contains('on')
      };
    }, { today: TODAY });
    console.log(JSON.stringify(out, null, 1));
    expect(out.flag).toBe(false);
    expect(out.value).toBe('1.510');     // petrol's own published cost
    expect(out.ticked).toBe(false);
  });
});

test.describe('what reaches the database', () => {

  async function save(page, fn) {
    return page.evaluate(async (body) => {
      document.getElementById('s-customer').value = 'Example Timbers';
      document.getElementById('s-location').value = 'Norton';
      document.getElementById('s-litres').value = '10000';
      document.getElementById('s-price').value = '1.58';
      currentUser = { id: 'u1', email: 'rep@example.com' };
      currentProfile = { full_name: 'Sample Rep A' };
      eval(body);

      let sent = null, said = null;
      const realFrom = sb.from, realAlert = window.alert;
      window.alert = m => { said = m; };
      sb.from = (table) => ({
        // Only the sale itself: recordSale goes on to touch other tables.
        insert(p){ if (table === 'sales') sent = p;
          return { select: () => Promise.resolve({ data:[{ id:99 }], error:null }) }; },
        select(){ return { eq(){ return { maybeSingle(){ return Promise.resolve({ data:null, error:null }); } }; },
                           ilike(){ return Promise.resolve({ data:[], error:null }); },
                           order(){ return Promise.resolve({ data:[], error:null }); } }; }
      });
      try { await recordSale(); } catch(e) {}
      window.alert = realAlert; sb.from = realFrom;
      return { sent, said };
    }, fn);
  }

  test('an ordinary sale carries the published cost and is not flagged', async ({ page }) => {
    await arm(page, 1.42);
    const out = await save(page, '');
    console.log(JSON.stringify(out.sent, null, 1));
    expect(out.sent.cost_price).toBe(1.42);
    expect(out.sent.cost_special).toBe(false);
  });

  test('a special sale carries its own cost and the flag', async ({ page }) => {
    await arm(page, 1.42);
    const out = await save(page,
      "toggleSpecial(); document.getElementById('s-cost').value = '1.380';");
    console.log(JSON.stringify(out.sent, null, 1));
    expect(out.sent.cost_price).toBe(1.38);
    expect(out.sent.cost_special).toBe(true);
  });

  test('ticked but left empty is refused rather than saved as nothing', async ({ page }) => {
    await arm(page, 1.42);
    const out = await save(page,
      "toggleSpecial(); document.getElementById('s-cost').value = '';");
    console.log(JSON.stringify(out, null, 1));
    expect(out.sent).toBeNull();
    expect(out.said).toContain('Enter the special price');
  });
});

test.describe('the office side', () => {

  // Niel grants a special price by message or word of mouth. He does not have
  // to log it anywhere, so his page must not grow a list for him to police.
  test('the Supply page does not ask Niel to check specials', async ({ page }) => {
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    const out = await page.evaluate(() => ({
      panel:  document.querySelectorAll('#sup-specials').length,
      hooked: typeof SupplyApp.__specials,
      asks:   document.documentElement.outerHTML.includes("eq('cost_special', true)")
    }));
    console.log(JSON.stringify(out, null, 1));
    expect(out.panel).toBe(0);              // no table of specials on his page
    expect(out.hooked).toBe('undefined');   // nothing left rendering one
    expect(out.asks).toBe(false);           // and it no longer queries for them
  });

  // A red warning every single morning about a fuel nobody trades is how you
  // teach somebody to ignore the box. Unset-and-unsold must stay quiet.
  test('an unsold fuel with no cost does not raise the alarm', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(async ({ today }) => {
      const costRows = [{ cost_date: today, fuel_type:'Diesel', cost_per_litre:1.42,
                          set_by:'Niel', set_at: today + 'T06:12:00+02:00', note:null }];
      // Diesel is costed and sold. Nothing at all on Petrol or Paraffin.
      const saleRows = [{ sale_date: today, fuel_type:'Diesel', cost_price:1.42, status:'pending' }];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, eq:()=>api, not:()=>api, order:()=>api,
        maybeSingle:()=>Promise.resolve({data:null,error:null}),
        then(res){ return Promise.resolve({ data: t === 'fuel_costs' ? costRows : saleRows, error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      const el = document.getElementById('sup-msg');
      return { text: el.textContent.replace(/\s+/g,' ').trim(), html: el.innerHTML };
    }, { today: TODAY });

    console.log(JSON.stringify(out.text));
    expect(out.text).toContain('no cost in force');
    expect(out.text).toContain('been sold today either');
    expect(out.html).not.toContain('\u26A0');          // no warning triangle
    expect(out.html).not.toContain('var(--red)');      // and nothing in red
    expect(errs).toEqual([]);
  });

  // The one case that IS worth shouting about: litres already out the door
  // today with no cost against them.
  test('a sale logged today with no cost does raise the alarm', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);

    const out = await page.evaluate(async ({ today }) => {
      const saleRows = [
        { sale_date: today, fuel_type:'Diesel', cost_price:null, status:'pending' },
        { sale_date: today, fuel_type:'Diesel', cost_price:null, status:'pending' },
        { sale_date: today, fuel_type:'Petrol', cost_price:null, status:'cancelled' }
      ];
      const mk = t => { const api = {
        select:()=>api, gte:()=>api, eq:()=>api, not:()=>api, order:()=>api,
        maybeSingle:()=>Promise.resolve({data:null,error:null}),
        then(res){ return Promise.resolve({ data: t === 'fuel_costs' ? [] : saleRows, error:null }).then(res); }
      }; return api; };
      await SupplyApp.init({ from: mk, auth:{ getUser:()=>Promise.resolve({data:{user:null}}) } });
      const el = document.getElementById('sup-msg');
      return { text: el.textContent.replace(/\s+/g,' ').trim(), html: el.innerHTML };
    }, { today: TODAY });

    console.log(JSON.stringify(out.text));
    expect(out.text).toContain('2 sales have been logged today on Diesel');
    expect(out.text).not.toContain('Petrol');   // cancelled sales do not count
    expect(out.html).toContain('var(--red)');
    expect(errs).toEqual([]);
  });

  test('the Accounts tracker marks a special in both copies', async ({ page }) => {
    for (const app of ['/accounts/', '/admin/']) {
      await page.goto(app);
      await page.waitForTimeout(2300);
      const src = await page.evaluate(() => document.documentElement.outerHTML);
      expect(src, app + ' must fetch the column').toContain('cost_special,round_trip');
      expect(src, app + ' must carry the flag').toContain('costSpecial:!!s.cost_special');
      expect(src, app + ' must mark the cell').toContain('const specialMark');
      console.log(app + ' tracker wired for specials');
    }
  });
});
