const { test, expect } = require('@playwright/test');

// The Mike Alarm, after Dec 2026: selling below cost is sometimes the right
// call to stay competitive, so the rep acknowledges it once rather than being
// interrogated every time.
//
// The safeguard that must survive: the acknowledgement is tied to the EXACT
// pair of figures it was given for. A rep who swaps the cost and sell prices
// by mistake has never acknowledged THAT pair, so they are still asked. This
// is the mistake that reached invoicing once already.
//
// These assert the TICK ON SCREEN rather than the internal flag, because the
// tick is what the rep reads and what the save path is driven from.

for (const app of ['/', '/admin/']) {

  const scoped = fn => `(() => { const scope = (typeof SalesApp !== 'undefined') ? SalesApp : window; return (${fn})(scope); })()`;

  const arm = async (page, cost, price, litres) => {
    await page.goto(app);
    await page.waitForTimeout(2400);
    return page.evaluate(({ cost, price, litres }) => {
      const scope = (typeof SalesApp !== 'undefined') ? SalesApp : window;
      const box = document.getElementById('s-cost');
      box.readOnly = false;            // a published cost would lock it
      box.value = cost;
      document.getElementById('s-price').value = price;
      document.getElementById('s-litres').value = litres;
      scope.checkCostVsPrice();
      const w = document.getElementById('cost-warn');
      return {
        shown: w.style.display === 'block',
        text: w.textContent.replace(/\s+/g,' ').trim(),
        ticked: !!document.querySelector('#belowcost-box.on')
      };
    }, { cost, price, litres });
  };

  test(`${app} the notice shows the real loss and starts unticked`, async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    const out = await arm(page, '1.772', '1.700', '40000');
    console.log(app + ' ' + JSON.stringify(out, null, 1));
    expect(out.shown).toBe(true);
    expect(out.text).toContain('Mike Alarm');
    expect(out.text).toContain('$1.772');
    expect(out.text).toContain('$1.700');
    expect(out.text).toContain('2,880.00');        // (1.772 - 1.700) x 40,000
    expect(out.text).toContain('40,000 litres');
    expect(out.text).toContain('Yes, this is deliberate');
    expect(out.ticked).toBe(false);                // nothing acknowledged yet
    expect(errs).toEqual([]);
  });

  test(`${app} ticking it, and ticking it again to undo`, async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    let dialogs = 0;
    page.on('dialog', d => { dialogs++; d.dismiss(); });
    await arm(page, '1.772', '1.700', '40000');

    const out = await page.evaluate(() => {
      const scope = (typeof SalesApp !== 'undefined') ? SalesApp : window;
      scope.toggleBelowCost();
      const on = !!document.querySelector('#belowcost-box.on');
      scope.toggleBelowCost();
      return { on, off: !document.querySelector('#belowcost-box.on') };
    });
    console.log(app + ' ' + JSON.stringify(out));
    expect(out.on).toBe(true);
    expect(out.off).toBe(true);
    expect(dialogs).toBe(0);           // ticking must never pop anything up
    expect(errs).toEqual([]);
  });

  // THE IMPORTANT ONE. Acknowledging $1.772/$1.700 must not acknowledge a
  // later $1.772/$1.200, which is what a swapped pair looks like.
  test(`${app} changing either figure cancels the acknowledgement`, async ({ page }) => {
    await arm(page, '1.772', '1.700', '40000');
    const out = await page.evaluate(() => {
      const scope = (typeof SalesApp !== 'undefined') ? SalesApp : window;
      const on = () => !!document.querySelector('#belowcost-box.on');
      scope.toggleBelowCost();
      const afterTick = on();

      // the rep edits the sell price down - a different decision entirely
      document.getElementById('s-price').value = '1.200';
      scope.checkCostVsPrice();
      const afterPriceChange = on();

      // re-acknowledging the new pair works
      scope.toggleBelowCost();
      const afterReTick = on();

      // and now the COST moves instead
      document.getElementById('s-cost').value = '1.900';
      scope.checkCostVsPrice();
      return { afterTick, afterPriceChange, afterReTick, afterCostChange: on() };
    });
    console.log(app + ' ' + JSON.stringify(out, null, 1));
    expect(out.afterTick).toBe(true);
    expect(out.afterPriceChange).toBe(false);   // the safeguard
    expect(out.afterReTick).toBe(true);
    expect(out.afterCostChange).toBe(false);    // works for the cost too
  });

  test(`${app} a healthy margin shows no notice at all`, async ({ page }) => {
    const out = await arm(page, '1.400', '1.700', '40000');
    console.log(app + ' ' + JSON.stringify(out));
    expect(out.shown).toBe(false);
  });

  test(`${app} switching fuel clears the acknowledgement`, async ({ page }) => {
    await arm(page, '1.772', '1.700', '40000');
    const out = await page.evaluate(() => {
      const scope = (typeof SalesApp !== 'undefined') ? SalesApp : window;
      scope.toggleBelowCost();
      const before = !!document.querySelector('#belowcost-box.on');
      scope.selectFuel('Petrol', document.getElementById('fuel-petrol'));
      return { before, after: !!document.querySelector('#belowcost-box.on') };
    });
    console.log(app + ' ' + JSON.stringify(out));
    expect(out.before).toBe(true);
    expect(out.after).toBe(false);
  });
}

// --- the save path itself, end to end on the rep app ----------------------
// Reading the guard in the source is not evidence that the save goes
// through. These drive recordSale() and count the pop-ups.

const SALE_BASE = {
  customer: 'Example Mining', location: 'Harare', fuel_type: 'Diesel',
  litres: '40000', price: '1.700', cost: '1.772'
};

async function drive(page, { tick }) {
  await page.goto('/');
  await page.waitForTimeout(2400);
  return page.evaluate(async ({ s, tick }) => {
    currentUser = { id: 'u-rep', email: 'rep@example.com' };
    currentProfile = { full_name: 'Sample Rep', role: 'rep' };
    allSales = [];

    let dialogs = 0;
    const alerts = [];
    window.confirm = () => { dialogs++; return true; };   // say yes if asked
    window.alert = m => alerts.push(String(m));

    let sent = null;
    const realFrom = sb.from.bind(sb);
    sb.from = table => (table === 'sales')
      ? { insert: p => { sent = p; return { select: () => ({ single: () => Promise.resolve({ data: { id: 1, ...p }, error: null }) }) }; } }
      : realFrom(table);
    loadSales = async () => {};
    renderSales = () => {};
    renderDash = () => {};

    const d = new Date();
    document.getElementById('s-date').value = d.getFullYear() + '-' +
      String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
    document.getElementById('s-customer').value = s.customer;
    document.getElementById('s-location').value = s.location;
    document.getElementById('s-litres').value = s.litres;
    document.getElementById('s-price').value = s.price;
    const c = document.getElementById('s-cost');
    c.readOnly = false;
    c.value = s.cost;
    checkCostVsPrice();
    if (tick) toggleBelowCost();

    let threw = null;
    try { await recordSale(); } catch (e) { threw = String(e && e.message || e); }
    return { dialogs, alerts, threw,
             sentCost: sent && sent.cost_price, sentPrice: sent && sent.price_per_litre };
  }, { s: SALE_BASE, tick });
}

// Assert the sale ACTUALLY WENT THROUGH as well as counting pop-ups. A
// recordSale() that bails early on some unrelated missing field also raises
// no dialog, and would pass a dialogs-only check while testing nothing.
test('ticked: the save goes straight through, no pop-up', async ({ page }) => {
  const out = await drive(page, { tick: true });
  console.log(JSON.stringify(out, null, 1));
  expect(out.alerts).toEqual([]);
  expect(out.threw).toBeNull();
  expect(out.sentCost).toBe(1.772);      // it really reached the insert
  expect(out.sentPrice).toBe(1.7);
  expect(out.dialogs).toBe(0);           // and asked nothing on the way
});

test('not ticked: the save still asks, so a swapped pair is caught', async ({ page }) => {
  const out = await drive(page, { tick: false });
  console.log(JSON.stringify(out, null, 1));
  expect(out.alerts).toEqual([]);
  expect(out.threw).toBeNull();
  expect(out.dialogs).toBe(1);           // the pop-up still guards it
  expect(out.sentCost).toBe(1.772);      // and saying yes still records it
});
