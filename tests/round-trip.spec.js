const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');
const fs = require('fs');
const path = require('path');

// The "Round trip" tick box is a REFERENCE marker. It is recorded against the
// sale and printed on the Commission report, and it must not move a single
// figure. The calculator is the only place the leg count changes arithmetic.

for (const [app, url, prefix] of [['rep app', '/', ''], ['admin', '/admin/', 'SalesApp.']]) {

  test(`${app}: the tick box is on the record page and starts unticked`, async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto(url);
    await page.waitForTimeout(2300);

    const out = await page.evaluate(() => {
      const box = document.getElementById('rt-box');
      const label = box && box.parentElement;
      return {
        exists: !!box,
        text: label ? label.textContent.trim() : null,
        onAtStart: box ? box.classList.contains('on') : null,
        // the handler the markup actually calls
        handler: label ? label.getAttribute('onclick') : null,
      };
    });
    console.log(app + ' ' + JSON.stringify(out));

    expect(out.exists).toBe(true);
    expect(out.text).toContain('Round trip');
    // Nothing is claimed until the rep says so.
    expect(out.onAtStart).toBe(false);
    // Admin's modules are IIFEs - a bare handler name silently does nothing.
    expect(out.handler).toBe(prefix + 'toggleRoundTrip(event)');

    expect(realErrors(errs)).toEqual([]);
  });

  test(`${app}: ticking it flips the box and nothing else`, async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto(url);
    await page.waitForTimeout(2300);

    const out = await page.evaluate(() => {
      const box = document.getElementById('rt-box');
      const label = box.parentElement;
      const priceBefore = document.getElementById('s-price').value;
      label.click();
      const after = box.classList.contains('on');
      label.click();
      const back = box.classList.contains('on');
      return { after, back, priceBefore, priceAfter: document.getElementById('s-price').value };
    });
    console.log(app + ' ' + JSON.stringify(out));

    expect(out.after).toBe(true);
    expect(out.back).toBe(false);
    // A reference marker must not disturb the rest of the form.
    expect(out.priceAfter).toBe(out.priceBefore);

    expect(realErrors(errs)).toEqual([]);
  });

  test(`${app}: the calculator charges two legs or one`, async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto(url);
    await page.waitForTimeout(2300);

    const out = await page.evaluate(() => {
      const set = (id, v) => { document.getElementById(id).value = v; };
      set('calc-dist', '100'); set('calc-litres', '10000');
      set('calc-depot', '1.94'); set('calc-markup', '0'); set('calc-cpkm', '2.40');

      const run = () => {
        document.querySelector('#calc-result') && null;
        return null;
      };
      run();

      // Tom's terms: a RETURN LEG is there and back (two legs, the default);
      // a ROUND TRIP goes right round and back without retracing the
      // outbound road, so only one leg is charged.
      const returnBtn = document.getElementById('calc-leg-return');
      const roundBtn  = document.getElementById('calc-leg-round');

      // default: return leg selected
      const defaultSelected = returnBtn.classList.contains('selected') && !roundBtn.classList.contains('selected');
      const labels = { ret: returnBtn.textContent.trim(), round: roundBtn.textContent.trim() };

      const calcBtn = [...document.querySelectorAll('button')]
        .find(b => b.textContent.trim() === 'Calculate');
      calcBtn.click();
      const two = document.getElementById('r-transport').textContent;
      const twoTotal = document.getElementById('r-total').textContent;

      roundBtn.click();
      calcBtn.click();
      const one = document.getElementById('r-transport').textContent;
      const oneTotal = document.getElementById('r-total').textContent;

      return { defaultSelected, labels, two, twoTotal, one, oneTotal,
               oneNowSelected: roundBtn.classList.contains('selected'),
               roundNowOff: !returnBtn.classList.contains('selected') };
    });
    console.log(app + ' ' + JSON.stringify(out));

    // Return leg is the default, so the calculator answers as it always has.
    expect(out.defaultSelected).toBe(true);
    // The labels must not drift back to the wrong way round.
    expect(out.labels.ret).toBe('Return leg');
    expect(out.labels.round).toBe('Round trip');

    // 100km x 2.40 x 2 / 10,000 = 0.0480     and one leg is exactly half
    expect(out.two).toContain('0.0480');
    expect(out.two).toContain('2 legs');
    expect(out.one).toContain('0.0240');
    expect(out.one).toContain('1 leg');

    // delivered price moves by exactly the transport saved
    expect(out.twoTotal).toContain('1.9880');
    expect(out.oneTotal).toContain('1.9640');

    expect(out.oneNowSelected).toBe(true);
    expect(out.roundNowOff).toBe(true);

    expect(realErrors(errs)).toEqual([]);
  });
}

// ---------------------------------------------------------------------------
// The Commission export. The column is appended so no existing formula shifts.
// ---------------------------------------------------------------------------
test('the commission export gains a Round trip column without shifting any formula', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'admin', 'index.html'), 'utf8');

  // the new column is read from the database
  expect(src).toContain('distance_km, round_trip');

  // Read the real header list out of the source and check POSITIONS, rather
  // than pinning Round trip as the last column. Two more columns have since
  // been appended after it (Route link, Legs charged), which broke the old
  // '..."Round trip (reference only)"];' check — while the thing that check
  // existed to guard, that nothing is ever inserted BEFORE column 25, was
  // still perfectly true. Positions survive an append; a pinned tail does not.
  const headerSrc = src.match(/const headers = \[([\s\S]*?)\];/);
  expect(headerSrc, 'could not find the commission export header list').not.toBeNull();
  const headers = JSON.parse('[' + headerSrc[1].replace(/\s+/g, ' ').trim() + ']');

  expect(headers[23], 'column 24 must still be Paid?').toBe('Paid?');
  expect(headers[24], 'column 25 must still be Round trip')
    .toBe('Round trip (reference only)');

  // written to column 25, not inserted mid-sheet
  expect(src).toContain('set(r,25,S(sale.round_trip === true');

  // The sheet range and the column widths must both cover every header —
  // asserted against the header list itself, so appending a column cannot
  // leave the range or the widths quietly one short.
  const refCols = src.match(/ws\["!ref"\] = "A1:"\+addr\(sm\+2,(\d+)\);/);
  expect(refCols, 'could not find the sheet range').not.toBeNull();
  expect(+refCols[1], 'the sheet range must cover every header').toBe(headers.length);

  const widths = src.match(/ws\["!cols"\] = (\[[^\]]*\])\.map\(w=>\(\{wch:w\}\)\)/);
  expect(widths, 'could not find the column widths').not.toBeNull();
  expect(JSON.parse(widths[1]).length, 'one width per column').toBe(headers.length);

  // The transport formula. This USED to be a hard "*2" with a comment saying
  // the tick box must never reach it — and that was the right rule then. It
  // was deliberately changed afterwards: a round trip that has been audited
  // now charges ONE leg, and the multiplier was moved out into column AA so
  // the auditor can see it and type over it. The old assertion was guarding a
  // decision that had since been reversed, so it was failing for being out of
  // date rather than for catching anything.
  //
  // What still has to hold is the shape: distance x price-per-km x legs,
  // divided by litres, with legs read from a CELL rather than hard-coded.
  expect(src).toContain('set(r,6,F("E"+r+"*$B$3*AA"+r+"/C"+r,D4));');
  expect(src).toContain('set(r,27,N(legs,"0"));');

  // CRITICAL: one leg is only ever allowed when the rep both ticked Round
  // trip AND pasted a route link that passes URL_RE. A tick on its own must
  // never discount a load — that is the whole point of the route audit.
  expect(src).toMatch(
    /const legs = \(sale\.round_trip === true &&\s*URL_RE\.test\(String\(sale\.route_url \|\| ""\)\.trim\(\)\)\) \? 1 : 2;/);

  // and the formula columns that follow are untouched
  expect(src).toContain('set(r,7,F(g("$D"+r+"+F"+r),D4));');
  expect(src).toContain('set(r,24,S(sale.paid ? "Yes" : "No"));');
});

test('both record forms send round_trip when a sale is saved', () => {
  const rep   = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const admin = fs.readFileSync(path.join(__dirname, '..', 'admin', 'index.html'), 'utf8');

  // new sale
  expect(rep).toContain('round_trip: roundTrip,');
  expect(admin).toContain('round_trip: roundTrip,');

  // And an edit, otherwise correcting a sale would silently drop the marker.
  //
  // This was pinned to the exact neighbouring text on both sides of
  // `round_trip: roundTrip`, which broke the moment the route-audit fields
  // were added next to it (route_url and its two stamps in the rep app,
  // ...routeFields() in the admin app) — while the thing it was checking was
  // still perfectly true. Look INSIDE the edit payload instead, so adding a
  // field beside it cannot fail the test and removing round_trip still does.
  const editPayload = (src, label) => {
    const end = src.indexOf(".eq('id', editingSaleId)");
    expect(end, `${label}: could not find the edit-save call`).toBeGreaterThan(-1);
    const start = src.lastIndexOf('.update(', end);
    expect(start, `${label}: could not find the start of the edit payload`).toBeGreaterThan(-1);
    return src.slice(start, end);
  };
  expect(editPayload(rep, 'rep app')).toContain('round_trip: roundTrip');
  expect(editPayload(admin, 'admin app')).toContain('round_trip: roundTrip');

  // and it is restored when a sale is reopened for editing
  expect(rep).toContain('setRoundTrip(sale.round_trip);');
  expect(admin).toContain('setRoundTrip(sale.round_trip);');
});
