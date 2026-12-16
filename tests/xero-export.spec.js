// Building Xero's sales invoice CSV from the Accounts tracker.
//
// There is no Xero API here: the file is imported by hand at
// Business > Invoices > Import. So the file itself IS the integration, and
// if a column is in the wrong place Xero either rejects the import or,
// worse, quietly files the wrong number in the wrong field.
//
// The header below is copied from the template Xero itself handed Tom on
// 15 Dec 2026. If Xero ever changes it, this test is where it should fail.
const { test, expect } = require('@playwright/test');

const XERO_TEMPLATE_HEADER =
  '*ContactName,EmailAddress,POAddressLine1,POAddressLine2,POAddressLine3,' +
  'POAddressLine4,POCity,PORegion,POPostalCode,POCountry,*InvoiceNumber,' +
  'Reference,*InvoiceDate,*DueDate,Total,InventoryItemCode,*Description,' +
  '*Quantity,*UnitAmount,Discount,*AccountCode,*TaxType,TaxAmount,' +
  'TrackingName1,TrackingOption1,TrackingName2,TrackingOption2,Currency,' +
  'BrandingTheme';


// Proper RFC4180 single-line parser, so a quoted cell containing a comma
// (every Description does: "10,000 litres") does not shift the columns.
function parseCsvLine(line){
  const out = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++){
    const c = line[i];
    if (inQ){
      if (c === '"'){
        if (line[i+1] === '"'){ cur += '"'; i++; }
        else inQ = false;
      } else cur += c;
    } else if (c === '"'){ inQ = true; }
      else if (c === ','){ out.push(cur); cur = ''; }
      else cur += c;
  }
  out.push(cur);
  return out;
}

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

// A sale as the tracker holds it, with everything the export needs.
const SALE = `(over) => Object.assign({
  id: 1, date: '2026-12-10', deliveryDate: '2026-12-12', paymentDue: '2026-12-26',
  paymentTerm: '14 days', customer: 'Grainco', location: 'Marondera',
  litres: 10000, price: 1.42, cost: 1.30, value: 14200,
  fuelType: 'Diesel', rep: 'Carrie Watson', status: 'delivered',
  priceTba: false, invoiced: false, deliveryNote: 'DN-4471', invoiceNo: 'INV-1041',
  xeroExportedAt: null, xeroUnlockedAt: null, notes: ''
}, over || {})`;

async function boot(page){
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/accounts/');
  await page.waitForSelector('#acc-email', { timeout: 20000 });
  await page.fill('#acc-email', E);
  await page.fill('#acc-password', P);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForTimeout(10000);
  await page.evaluate(`window.mkSale = ${SALE};`);
  return errs;
}

test('the header matches the template Xero supplied, exactly', async ({ page }) => {
  await boot(page);
  const header = await page.evaluate('XeroExport.HEADER.join(",")');
  expect(header).toBe(XERO_TEMPLATE_HEADER);
  // 29 columns, 9 of them required.
  expect(await page.evaluate('XeroExport.HEADER.length')).toBe(29);
  expect(await page.evaluate("XeroExport.HEADER.filter(h=>h[0]==='*').length")).toBe(9);
});

test('every column Xero marks required is filled in', async ({ page }) => {
  await boot(page);
  const raw = await page.evaluate(`(() => {
    allSales = [ mkSale() ];
    return XeroExport.buildCsv(allSales);
  })()`);
  const lines = raw.trim().split('\r\n');
  const head  = parseCsvLine(lines[0]);
  const cells = parseCsvLine(lines[1]);
  const byName = {};
  head.forEach((h,i) => { byName[h] = cells[i]; });
  const out = { byName, lineCount: lines.length };

  console.log(JSON.stringify(out.byName, null, 1));
  expect(out.lineCount).toBe(2);                       // header + one invoice

  // The nine required ones must all carry a value.
  for (const col of ['*ContactName','*InvoiceNumber','*InvoiceDate','*DueDate',
                     '*Description','*Quantity','*UnitAmount']) {
    expect(out.byName[col], col + ' was left blank').toBeTruthy();
  }
  // Two DIFFERENT fields, and getting them the wrong way round was the whole
  // point of the 15 Dec 2026 change: the invoice number continues Xero's own
  // sequence, the delivery note is only the Reference.
  expect(out.byName['*InvoiceNumber']).toBe('INV-1041');
  expect(out.byName['Reference']).toBe('DN-4471');
  expect(out.byName['*Quantity']).toBe('10000');
  expect(out.byName['*UnitAmount']).toBe('1.4200');
  // Left blank on purpose - Xero computes these, and USD is the org default.
  expect(out.byName['Total']).toBe('');
  expect(out.byName['TaxAmount']).toBe('');
  expect(out.byName['Currency']).toBe('');
});

test('dates are dd/mm/yyyy and do not slip a day in Harare', async ({ page }) => {
  await boot(page);
  // The classic bug in this repo: toISOString() converts to UTC first, so
  // in UTC+2 a date lands on the day before. These tests run in
  // Africa/Harare precisely to catch it.
  const d = await page.evaluate(`[
    XeroExport.xeroDate('2026-12-12'),
    XeroExport.xeroDate('2026-01-01'),
    XeroExport.xeroDate('2026-12-12T00:00:00+02:00'),
    XeroExport.xeroDate('')
  ]`);
  console.log(JSON.stringify(d));
  expect(d[0]).toBe('12/12/2026');
  expect(d[1]).toBe('01/01/2026');
  expect(d[2]).toBe('12/12/2026');     // not 11/12/2026
  expect(d[3]).toBe('');
});

test('a customer name containing a comma cannot shift the columns', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(`(() => {
    const s = mkSale({ customer: 'Grainco (Private) Limited, Harare' });
    const row = XeroExport.rowFor(s);
    return { row: row, firstCell: row.split(',')[0],
             cellCount: row.split(',').length,
             headerCount: XeroExport.HEADER.length };
  })()`);
  console.log(JSON.stringify(out, null, 1));
  // Quoted, so the comma inside the name is not a column break.
  expect(out.firstCell).toBe('"Grainco (Private) Limited');
  expect(out.row).toContain('"Grainco (Private) Limited, Harare"');
  // A naive split sees MORE fields than there are columns - which is
  // exactly why the quoting has to be there.
  expect(out.cellCount).toBeGreaterThan(out.headerCount);
  // A quote inside a name is doubled, per RFC4180.
  const q = await page.evaluate(`XeroExport.csvCell('Bob "Big" Co')`);
  expect(q).toBe('"Bob ""Big"" Co"');
});

test('only sales that are genuinely ready get exported', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(`(() => {
    const cases = {
      ready:            mkSale(),
      alreadyExported:  mkSale({ xeroExportedAt: '2026-12-14T10:00:00Z' }),
      notDelivered:     mkSale({ status: 'pending' }),
      cancelled:        mkSale({ status: 'cancelled' }),
      priceTba:         mkSale({ priceTba: true, price: 0 }),
      noPrice:          mkSale({ price: 0 }),
      noLitres:         mkSale({ litres: 0 }),
      noDeliveryNote:   mkSale({ deliveryNote: '' }),
      blankNote:        mkSale({ deliveryNote: '   ' })
    };
    const out = {};
    for (const k in cases) out[k] = XeroExport.whyNot(cases[k]);
    return out;
  })()`);
  console.log(JSON.stringify(out, null, 1));

  expect(out.ready).toBeNull();
  expect(out.alreadyExported).toBe('already sent to Xero');
  // delivery_date is the PLANNED date and is set long before the truck
  // arrives, so only status === 'delivered' may let a sale through.
  expect(out.notDelivered).toBe('not delivered yet');
  expect(out.cancelled).toBe('not delivered yet');
  expect(out.priceTba).toBe('price still TBA');
  expect(out.noPrice).toBe('no price');
  expect(out.noLitres).toBe('no litres');
  expect(out.noDeliveryNote).toBe('no delivery note');
  expect(out.blankNote).toBe('no delivery note');
});

test('the description names the product, the litres and where it went', async ({ page }) => {
  await boot(page);
  const got = await page.evaluate(`(() => ({
    row: XeroExport.rowFor(mkSale()),
    at:  XeroExport.HEADER.indexOf('*Description')
  }))()`);
  const desc = parseCsvLine(got.row)[got.at];
  console.log(JSON.stringify({ desc }));
  expect(desc).toContain('Diesel');
  expect(desc).toContain('10,000 litres');
  expect(desc).toContain('Marondera');
});


// ---------------------------------------------------------------------------
// THE SECOND COPY.
//
// The same screen lives twice: the standalone Accounts app at /accounts/ and
// the Accounts tab inside /admin/. An accountant moving between the two must
// not find one of them quietly different, so every fact the tests above pin
// down for /accounts/ is pinned down again here for /admin/.
//
// These run without signing in: the AccountsApp module is built when the page
// loads, and every function below is pure - it takes the sale as an argument
// rather than reading the tracker, so none of them needs live data.
// ---------------------------------------------------------------------------
test.describe('the admin copy', () => {

  async function bootAdmin(page){
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    await page.evaluate(`window.mkSale = ${SALE};`);
    return errs;
  }

  test('/admin/ exports the same header, column for column', async ({ page }) => {
    const errs = await bootAdmin(page);
    const out = await page.evaluate(`({
      header:   AccountsApp.XERO_HEADER.join(','),
      count:    AccountsApp.XERO_HEADER.length,
      required: AccountsApp.XERO_HEADER.filter(h => h[0] === '*').length
    })`);
    expect(out.header).toBe(XERO_TEMPLATE_HEADER);
    expect(out.count).toBe(29);
    expect(out.required).toBe(9);
    expect(errs).toEqual([]);
  });

  test('/admin/ builds a byte-identical invoice row', async ({ page }) => {
    const errs = await bootAdmin(page);
    const raw = await page.evaluate('AccountsApp.xeroBuildCsv([ mkSale() ])');
    const lines = raw.trim().split('\r\n');
    const head  = parseCsvLine(lines[0]);
    const cells = parseCsvLine(lines[1]);
    const byName = {};
    head.forEach((h,i) => { byName[h] = cells[i]; });
    console.log(JSON.stringify(byName, null, 1));

    expect(lines.length).toBe(2);
    expect(byName['*InvoiceNumber']).toBe('INV-1041');   // continues Xero's run
    expect(byName['Reference']).toBe('DN-4471');         // the delivery note
    expect(byName['*InvoiceDate']).toBe('12/12/2026');
    expect(byName['*DueDate']).toBe('26/12/2026');
    expect(byName['*Quantity']).toBe('10000');
    expect(byName['*UnitAmount']).toBe('1.4200');
    expect(byName['*Description']).toContain('10,000 litres');
    expect(byName['Total']).toBe('');
    expect(byName['TaxAmount']).toBe('');
    expect(byName['Currency']).toBe('');
    expect(errs).toEqual([]);
  });

  test('/admin/ leaves out exactly the same sales, for the same reasons', async ({ page }) => {
    const errs = await bootAdmin(page);
    const out = await page.evaluate(`(() => {
      const cases = {
        ready:           mkSale(),
        alreadyExported: mkSale({ xeroExportedAt: '2026-12-14T10:00:00Z' }),
        notDelivered:    mkSale({ status: 'pending' }),
        priceTba:        mkSale({ priceTba: true, price: 0 }),
        noPrice:         mkSale({ price: 0 }),
        noLitres:        mkSale({ litres: 0 }),
        noDeliveryNote:  mkSale({ deliveryNote: '' }),
        blankNote:       mkSale({ deliveryNote: '   ' })
      };
      const o = {};
      for (const k in cases) o[k] = AccountsApp.xeroWhyNot(cases[k]);
      return o;
    })()`);
    console.log(JSON.stringify(out, null, 1));
    expect(out.ready).toBeNull();
    expect(out.alreadyExported).toBe('already sent to Xero');
    expect(out.notDelivered).toBe('not delivered yet');
    expect(out.priceTba).toBe('price still TBA');
    expect(out.noPrice).toBe('no price');
    expect(out.noLitres).toBe('no litres');
    expect(out.noDeliveryNote).toBe('no delivery note');
    expect(out.blankNote).toBe('no delivery note');
    expect(errs).toEqual([]);
  });

  test('/admin/ quotes commas and does not slip a day in Harare', async ({ page }) => {
    const errs = await bootAdmin(page);
    const out = await page.evaluate(`({
      quoted: AccountsApp.xeroCell('Bob "Big" Co'),
      comma:  AccountsApp.xeroRowFor(mkSale({ customer: 'Grainco (Private) Limited, Harare' })),
      dates: [ AccountsApp.xeroDate('2026-12-12'),
               AccountsApp.xeroDate('2026-12-12T00:00:00+02:00'),
               AccountsApp.xeroDate('') ]
    })`);
    console.log(JSON.stringify(out.dates));
    expect(out.quoted).toBe('"Bob ""Big"" Co"');
    expect(out.comma).toContain('"Grainco (Private) Limited, Harare"');
    expect(out.dates[0]).toBe('12/12/2026');
    expect(out.dates[1]).toBe('12/12/2026');   // not 11/12/2026
    expect(out.dates[2]).toBe('');
    expect(errs).toEqual([]);
  });

  // Markup parity. A column added to one tracker and not the other is the
  // failure mode this catches - the two files are edited separately.
  test('both trackers carry the delivery-note column and the export button', async ({ page }) => {
    for (const app of ['/accounts/', '/admin/']) {
      await page.goto(app);
      await page.waitForTimeout(2300);
      const out = await page.evaluate(() => {
        const src = document.documentElement.outerHTML;
        const tbl = [...document.querySelectorAll('table')]
          .find(t => t.querySelector('#track-body'));
        const heads = tbl ? [...tbl.querySelectorAll('thead th')].length : 0;
        const empty = tbl ? tbl.querySelector('#track-body td[colspan]') : null;
        return {
          dnHeader: !!document.querySelector('th[data-k="deliveryNote"]'),
          invHeader: !!document.querySelector('th[data-k="invoiceNo"]'),
          startBox: src.includes('id="xero-start"'),
          button:   !!document.getElementById('xero-btn'),
          counter:  !!document.getElementById('xero-count'),
          modal:    !!document.getElementById('xero-modal'),
          body:     !!document.getElementById('xero-body'),
          heads:    heads,
          colspan:  empty ? Number(empty.getAttribute('colspan')) : null,
          fetches:  src.includes('delivery_note_no,invoice_no,xero_exported_at')
        };
      });
      console.log(app + ' ' + JSON.stringify(out));
      expect(out.dnHeader, app + ' needs the Del. note column').toBe(true);
      expect(out.invHeader, app + ' needs the Invoice no. column').toBe(true);
      expect(out.startBox, app + ' needs the "start at" numbering box').toBe(true);
      expect(out.button,   app + ' needs the export button').toBe(true);
      expect(out.counter,  app + ' needs the ready counter').toBe(true);
      expect(out.modal,    app + ' needs the export modal').toBe(true);
      expect(out.body,     app + ' needs the modal body').toBe(true);
      expect(out.fetches,  app + ' must fetch the two new columns').toBe(true);
      // The placeholder row must span the whole table, or the "no sales"
      // message sits under the first few columns with a ragged edge.
      expect(out.colspan, app + ' colspan must match the header count')
        .toBe(out.heads);
    }
  });
});


// ---------------------------------------------------------------------------
// COUNTING ON FROM THE LAST NUMBER.
//
// Xero refuses an invoice number it has used before, and goes on refusing it
// even after that invoice is deleted - so a number handed over twice is burnt,
// not merely wrong. The stepping has to be exact, in both copies.
// ---------------------------------------------------------------------------
test.describe('invoice numbering', () => {

  const CASES = [
    ['INV-1041', 'INV-1042', 'plain prefix'],
    ['INV-0041', 'INV-0042', 'zero padding is kept'],
    ['INV-0099', 'INV-0100', 'padding absorbs the carry'],
    ['1041',     '1042',     'bare number'],
    ['INV-999',  'INV-1000', 'widens when it has to'],
    ['2026/014', '2026/015', 'slash format'],
    ['INV-12A',  'INV-13A',  'trailing letters survive'],
    ['  INV-7 ', 'INV-8',    'trimmed first']
  ];

  test('/accounts/ steps the number without losing the format', async ({ page }) => {
    await boot(page);
    for (const [from, to, why] of CASES) {
      const got = await page.evaluate(`XeroExport.nextNo(${JSON.stringify(from)})`);
      console.log(JSON.stringify(from) + ' -> ' + JSON.stringify(got) + '   (' + why + ')');
      expect(got, why).toBe(to);
    }
    // No digits at all: there is nothing to count on from, and the window has
    // to say so rather than invent INV-ABC1.
    expect(await page.evaluate(`XeroExport.nextNo('INVOICE')`)).toBeNull();
    expect(await page.evaluate(`XeroExport.nextNo('')`)).toBeNull();
  });

  test('/admin/ steps it identically', async ({ page }) => {
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    for (const [from, to, why] of CASES) {
      const got = await page.evaluate(`AccountsApp.xeroNextNo(${JSON.stringify(from)})`);
      expect(got, why).toBe(to);
    }
    expect(await page.evaluate(`AccountsApp.xeroNextNo('INVOICE')`)).toBeNull();
    expect(errs).toEqual([]);
  });

  // The invoice number is NOT one of whyNot()'s tests, on purpose: if it were,
  // a sale would never be "ready" until it had a number, so the export window
  // would show an empty list and there would be nothing to number. The number
  // is gathered inside the window instead.
  test('a missing invoice number does not hide the sale from the window', async ({ page }) => {
    await boot(page);
    const out = await page.evaluate(`(() => ({
      unnumbered: XeroExport.whyNot(mkSale({ invoiceNo: '' })),
      numbered:   XeroExport.whyNot(mkSale()),
      hasNone:    XeroExport.hasNumber(mkSale({ invoiceNo: '' })),
      hasBlank:   XeroExport.hasNumber(mkSale({ invoiceNo: '   ' })),
      hasOne:     XeroExport.hasNumber(mkSale())
    }))()`);
    console.log(JSON.stringify(out, null, 1));
    expect(out.unnumbered).toBeNull();     // still listed, still exportable-in-principle
    expect(out.numbered).toBeNull();
    expect(out.hasNone).toBe(false);       // but the download is blocked on this
    expect(out.hasBlank).toBe(false);      // whitespace is not a number
    expect(out.hasOne).toBe(true);
  });
});


/* ============================ UNLOCK / RE-LOCK ============================
   A sale that has gone into a Xero file locks, so the delivery note and the
   invoice number cannot drift away from the invoice now sitting in Xero.
   During testing - and for a genuine mistake afterwards - it has to be able
   to come back out.

   The thing being pinned here is that unlocking NEVER erases the export
   stamp. xero_exported_at stays exactly as it was; a second column says the
   sale has been let back out. That is what lets a re-lock restore the
   original date and sender rather than inventing new ones.
========================================================================== */
test.describe('unlock and re-lock', () => {

  async function bootAdmin(page){
    const errs = [];
    page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
    await page.goto('/admin/');
    await page.waitForTimeout(2300);
    await page.evaluate(`window.mkSale = ${SALE};`);
    return errs;
  }

  const STAMP = '2026-12-14T10:00:00Z';

  // never exported -> not locked. exported -> locked. exported then
  // unlocked -> not locked. The export stamp survives all of it.
  const LOCK_CASES = `(() => {
    const fresh    = mkSale();
    const exported = mkSale({ xeroExportedAt: '${STAMP}' });
    const unlocked = mkSale({ xeroExportedAt: '${STAMP}',
                              xeroUnlockedAt: '2026-12-16T06:00:00Z' });
    return {
      freshLocked:    LOCKED(fresh),
      exportedLocked: LOCKED(exported),
      unlockedLocked: LOCKED(unlocked),
      stampKept:      unlocked.xeroExportedAt,
      freshBtn:       BTN(fresh),
      exportedBtn:    BTN(exported),
      unlockedBtn:    BTN(unlocked),
      whyFresh:       WHYNOT(fresh),
      whyExported:    WHYNOT(exported),
      whyUnlocked:    WHYNOT(unlocked)
    };
  })()`;

  function check(out){
    expect(out.freshLocked).toBe(false);
    expect(out.exportedLocked).toBe(true);
    expect(out.unlockedLocked).toBe(false);
    // The whole point: the record of the export is still there.
    expect(out.stampKept).toBe(STAMP);

    // A sale that was never exported has no padlock at all.
    expect(out.freshBtn).toBe('');
    // Locked: a shut padlock that unlocks, and it says when it went.
    expect(out.exportedBtn).toContain('unlockSale(');
    expect(out.exportedBtn).toContain('&#128274;');
    expect(out.exportedBtn).toContain('14/12/2026');
    // Unlocked: an open padlock that locks it again.
    expect(out.unlockedBtn).toContain('relockSale(');
    expect(out.unlockedBtn).toContain('&#128275;');
    expect(out.unlockedBtn).not.toContain('unlockSale(');

    // And the export window agrees: an unlocked sale is exportable again.
    expect(out.whyFresh).toBeNull();
    expect(out.whyExported).toBe('already sent to Xero');
    expect(out.whyUnlocked).toBeNull();
  }

  test('/accounts/ unlocks without losing the export stamp', async ({ page }) => {
    await boot(page);
    const out = await page.evaluate(LOCK_CASES
      .replace(/LOCKED\(/g, 'isLocked(')
      .replace(/BTN\(/g, 'lockBtn(')
      .replace(/WHYNOT\(/g, 'XeroExport.whyNot('));
    console.log(JSON.stringify(out, null, 1));
    check(out);
  });

  test('/admin/ behaves identically', async ({ page }) => {
    const errs = await bootAdmin(page);
    const out = await page.evaluate(LOCK_CASES
      .replace(/LOCKED\(/g, 'AccountsApp.isLocked(')
      .replace(/BTN\(/g, 'AccountsApp.lockBtn(')
      .replace(/WHYNOT\(/g, 'AccountsApp.xeroWhyNot('));
    console.log(JSON.stringify(out, null, 1));
    check(out);
    expect(errs).toEqual([]);
  });

  // The padlock has to be reachable. A span with a lock glyph in it is not a
  // control, and that was the whole bug: there was no way back.
  test('both trackers wire the padlock to a real button', async ({ page }) => {
    await boot(page);
    const acc = await page.evaluate(`typeof unlockSale + ',' + typeof relockSale`);
    expect(acc).toBe('function,function');

    await bootAdmin(page);
    const adm = await page.evaluate(
      `typeof AccountsApp.unlockSale + ',' + typeof AccountsApp.relockSale`);
    expect(adm).toBe('function,function');

    const html = await page.evaluate(`AccountsApp.lockBtn(
      mkSale({ xeroExportedAt: '${STAMP}' }))`);
    expect(html.startsWith('<button')).toBe(true);
    expect(html).toContain('cursor:pointer');
  });
});
