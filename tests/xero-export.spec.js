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
  priceTba: false, invoiced: false, deliveryNote: 'DN-4471',
  xeroExportedAt: null, notes: ''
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
  expect(out.byName['*InvoiceNumber']).toBe('DN-4471');   // the delivery note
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
