// A submitted order, straight into the run builder from the map.
//
// Why it was needed: "+ Add to run" only ever lived on a CUSTOMER PIN, and a
// pin needs the customer to have a site record with coordinates, on a route,
// matching the map's route dropdown, with its status layer ticked. A sale for
// a customer with none of that drew an order badge and no pin at all - so
// there was nothing to click, however long you hunted.
//
// The ops planner and the admin app carry the same map code: ops in globals,
// admin inside LogisticsApp. Both are driven here, because this is one of the
// places the code lives twice and drifts quietly.

const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

const APPS = ['/ops/', '/admin/'];
const isAdmin = app => app === '/admin/';

const FIXTURE = `
window.mkFixture = function(){
  var PLACES = [
    { place:'Harare',    latitude:-17.83, longitude:31.05, parent:null },
    { place:'Marondera', latitude:-18.19, longitude:31.55, parent:null },
    { place:'Mazowe',    latitude:-17.51, longitude:30.97, parent:null },
    { place:'Shurugwi',  latitude:null,   longitude:null,  parent:null },
  ];
  // Two customers the map knows as sites, one it does not.
  var BOARD = [
    { site_id:11, name:'Border Timbers', place:'Marondera', lat:-18.20, lng:31.56,
      route_key:'mutare', route_name:'Mutare Road', board_status:'due_now',
      avg_litres:9000, avg_cycle_days:21, days_since_last:19, order_count:4 },
    { site_id:12, name:'Mukuyu Wines', place:'Marondera', lat:-18.17, lng:31.52,
      route_key:'mutare', route_name:'Mutare Road', board_status:'due_soon',
      avg_litres:5000, avg_cycle_days:30, days_since_last:12, order_count:2 },
    // on the board but never positioned, so it can never be a pin
    { site_id:13, name:'No Position Co', place:'Mazowe', lat:null, lng:null,
      route_key:'guruve', route_name:'Guruve Road', board_status:'due_now',
      avg_litres:7000, avg_cycle_days:28, days_since_last:26, order_count:1 },
  ];
  var SALES = [
    // customer IS a positioned site -> stop lands on the pin
    { id:1, customer:'Border Timbers', location:'Marondera', litres:36000,
      fuel_type:'Diesel', delivery_date:'2026-12-11', status:'pending', delivered_at:null },
    // same town, different customer, also a pin
    { id:2, customer:'Mukuyu Wines', location:'marondera ', litres:12000,
      fuel_type:'Diesel', delivery_date:'2026-12-12', status:'pending', delivered_at:null },
    // customer the map has NO pin for -> stop lands at the town
    { id:3, customer:'Jumbo Mine', location:'Mazowe', litres:20000,
      fuel_type:'Diesel', delivery_date:'2026-12-10', status:'pending', delivered_at:null },
    // on the board but unpositioned: still no pin, so still a town stop
    { id:4, customer:'No Position Co', location:'Mazowe', litres:8000,
      fuel_type:'Petrol', delivery_date:'2026-12-13', status:'pending', delivered_at:null },
    // never drawn at all: the town has no coordinates
    { id:5, customer:'Hill Farm', location:'Shurugwi', litres:9000,
      fuel_type:'Diesel', delivery_date:'2026-12-14', status:'pending', delivered_at:null },
    // excluded from the map: already delivered
    { id:6, customer:'Done Co', location:'Mazowe', litres:5000,
      fuel_type:'Petrol', delivery_date:'2026-12-01', status:'delivered',
      delivered_at:'2026-12-01T09:00:00+02:00' },
  ];
  var FLEETMAP = {
    vehicles:[{ id:'v1', fleet_no:'ST07', reg_no:'AFJ 2570', capacity_litres:40000,
      driver_optional:false, default_driver_id:'d1', contractor_id:null }],
    pumps:[], drivers:[{ id:'d1', full_name:'Tapiwa Moyo', phone:'0772123456' }],
    contractors:[], pos:{}, assign:{ '1': { sale_id:1, vehicle_id:'v1', pump_unit_id:null } },
  };
  return { PLACES:PLACES, SALES:SALES, BOARD:BOARD, FLEETMAP:FLEETMAP };
};
`;

// Runs fn in whichever scope the app keeps the map code in, with the run
// emptied first so one test cannot leak into the next.
async function inScope(page, app, body) {
  return page.evaluate(([a, fx, src]) => {
    (0, eval)(fx);
    const f = mkFixture();
    const scope = a ? LogisticsApp : window;
    if (a) {
      scope.__seed({ SALES: f.SALES, PLACES: f.PLACES, FLEETMAP: f.FLEETMAP,
                     BOARD: f.BOARD, RUN: [], sb: sb });
    } else {
      SALES = f.SALES; PLACES = f.PLACES; FLEETMAP = f.FLEETMAP; BOARD = f.BOARD; RUN = [];
    }
    return (0, eval)('(' + src + ')')(scope, f, a);
  }, [isAdmin(app), FIXTURE, body.toString()]);
}

async function boot(page, app) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.goto(app);
  await page.waitForTimeout(2500);
  return errs;
}

const run = (scope, isA) => isA ? scope.__run() : RUN;
const popup = (scope, isA, place) => isA
  ? scope.__orderPopup(place)
  : (() => { const g = orderGroups().groups.find(x => x.place === place);
             return g ? orderPopupHTML(g) : null; })();

/* ================================================================== */

for (const app of APPS) {

  test(app + ' every order in the popup offers a way into the run', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const html = (isA ? scope.__orderPopup('Mazowe')
        : (() => { const g = orderGroups().groups.find(x => x.place === 'Mazowe');
                   return orderPopupHTML(g); })());
      return {
        html: html,
        adds: (html.match(/addOrderStop\(/g) || []).length,
        all: /Add all 2 to the run/.test(html),
      };
    });

    // Both undelivered Mazowe orders get a button; the delivered one is not
    // on the map at all.
    expect(out.adds).toBe(2);
    expect(out.html).toContain('Jumbo Mine');
    expect(out.html).toContain('No Position Co');
    expect(out.html).not.toContain('Done Co');
    expect(out.all).toBe(true);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' a matched customer lands on its own pin, with the order’s real litres', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const add = isA ? scope.addOrderStop : addOrderStop;
      add(1);
      const R = isA ? scope.__run() : RUN;
      return { n: R.length, stop: R[0] && JSON.parse(JSON.stringify(R[0])) };
    });

    expect(out.n).toBe(1);
    expect(out.stop.name).toBe('Border Timbers');
    expect(out.stop.onPin).toBe(true);
    expect(out.stop.site_id).toBe(11);
    // The pin's own position, not the town centre.
    expect(out.stop.lat).toBeCloseTo(-18.20, 2);
    expect(out.stop.lng).toBeCloseTo(31.56, 2);
    // THE POINT: 36,000 L on the truck, not the 9,000 L this customer
    // usually takes. The pin could only ever offer the average.
    expect(out.stop.litres).toBe(36000);
    expect(out.stop.key).toBe('o1');
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' a customer with no pin still gets a stop, at the town', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const add = isA ? scope.addOrderStop : addOrderStop;
      add(3);   // Jumbo Mine - the map has no site for it at all
      add(4);   // No Position Co - on the board, but never given coordinates
      const R = isA ? scope.__run() : RUN;
      return JSON.parse(JSON.stringify(R));
    });

    expect(out.length).toBe(2);
    out.forEach(s => {
      expect(s.onPin).toBe(false);
      expect(s.site_id).toBe(null);
      expect(s.place).toBe('Mazowe');
      // The middle of the town. A town-level distance is honest and useful;
      // no stop at all is not.
      expect(s.lat).toBeCloseTo(-17.51, 2);
      expect(s.lng).toBeCloseTo(30.97, 2);
    });
    expect(out[0].litres).toBe(20000);
    expect(out[1].litres).toBe(8000);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' an order whose town has no coordinates is never offered', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const add = isA ? scope.addOrderStop : addOrderStop;
      add(5);   // Hill Farm, Shurugwi - no position on file
      const R = isA ? scope.__run() : RUN;
      const groups = (isA ? scope.orderGroups() : orderGroups());
      return { n: R.length, missing: Object.keys(groups.missing || {}) };
    });

    // Nothing is pushed with a null position - it would move the costing to
    // nowhere and the line on the map with it.
    expect(out.n).toBe(0);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' the same drop cannot be added twice from both sides', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const addPin = isA ? scope.addStop : addStop;
      const addOrd = isA ? scope.addOrderStop : addOrderStop;
      const R = () => isA ? scope.__run() : RUN;
      const html = () => isA ? scope.__orderPopup('Marondera')
        : (() => { const g = orderGroups().groups.find(x => x.place === 'Marondera');
                   return orderPopupHTML(g); })();

      addPin(11);                       // Border Timbers, from its pin
      const afterPin = R().length;
      const saysRemove = /− Remove/.test(html());
      addOrd(1);                        // the same customer, from the order
      const afterOrder = R().length;
      return { afterPin, afterOrder, saysRemove, key: R()[0].key };
    });

    expect(out.afterPin).toBe(1);
    // Adding the order for a customer already in the run by pin must not
    // make a second stop at the same place.
    expect(out.afterOrder).toBe(1);
    // And the order's button has to admit it is already in.
    expect(out.saysRemove).toBe(true);
    expect(out.key).toBe('s11');
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' removing works from either side and takes the right stop', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const addOrd = isA ? scope.addOrderStop : addOrderStop;
      const rm = isA ? scope.removeStop : removeStop;
      const R = () => isA ? scope.__run() : RUN;

      addOrd(1); addOrd(2); addOrd(3);
      const three = R().map(s => s.key);
      rm('o2');
      const two = R().map(s => s.key);
      // The pin popup now hands over the stop's key, not a site id.
      const pinHtml = isA ? null : popupHTML(BOARD[0]);
      return { three, two, pinHtml };
    });

    expect(out.three).toEqual(['o1', 'o2', 'o3']);
    expect(out.two).toEqual(['o1', 'o3']);
    if (out.pinHtml !== null) {
      // Border Timbers is in the run by order, so its pin offers Remove and
      // passes the order's key through.
      expect(out.pinHtml).toContain("removeStop('o1')");
    }
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' add all, then take all out', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const addG = isA ? scope.addOrderGroup : addOrderGroup;
      const rmG = isA ? scope.removeOrderGroup : removeOrderGroup;
      const R = () => isA ? scope.__run() : RUN;
      const html = () => isA ? scope.__orderPopup('Mazowe')
        : (() => { const g = orderGroups().groups.find(x => x.place === 'Mazowe');
                   return orderPopupHTML(g); })();

      addG(encodeURIComponent('Mazowe'));
      const added = R().map(s => s.key);
      const litres = R().reduce((a, s) => a + s.litres, 0);
      const nowSaysTakeOut = /Take all 2 out of the run/.test(html());
      rmG(encodeURIComponent('Mazowe'));
      return { added, litres, nowSaysTakeOut, after: R().length };
    });

    expect(out.added).toEqual(['o3', 'o4']);
    expect(out.litres).toBe(28000);
    // With everything in, the wide button flips to taking them back out.
    expect(out.nowSaysTakeOut).toBe(true);
    expect(out.after).toBe(0);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' the popup says where each stop would land', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => ({
      marondera: isA ? scope.__orderPopup('Marondera')
        : orderPopupHTML(orderGroups().groups.find(x => x.place === 'Marondera')),
      mazowe: isA ? scope.__orderPopup('Mazowe')
        : orderPopupHTML(orderGroups().groups.find(x => x.place === 'Mazowe')),
    }));

    // Both Marondera customers are positioned sites.
    expect((out.marondera.match(/ordtag">pin</g) || []).length).toBe(2);
    expect(out.marondera).not.toContain('ordtag town');
    // Neither Mazowe one is.
    expect((out.mazowe.match(/ordtag town">town</g) || []).length).toBe(2);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' a loose name still finds its pin', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      const sf = isA ? scope.__siteForSale : siteForSale;
      return {
        exact:   (sf({ customer: 'Border Timbers' })    || {}).site_id || null,
        spacing: (sf({ customer: 'border  timbers ' })  || {}).site_id || null,
        punct:   (sf({ customer: 'Border-Timbers' })    || {}).site_id || null,
        other:   (sf({ customer: 'Border Timbers Ltd' })|| {}).site_id || null,
        unposi:  (sf({ customer: 'No Position Co' })    || {}).site_id || null,
        blank:   (sf({ customer: '' })                  || {}).site_id || null,
      };
    });

    expect(out.exact).toBe(11);
    // Reps type names, they do not pick them from a list.
    expect(out.spacing).toBe(11);
    expect(out.punct).toBe(11);
    // But it does not guess: a different name is a different customer, and a
    // wrong pin would put the truck at the wrong gate.
    expect(out.other).toBe(null);
    // On the board, but with no position - so not a pin, and a town stop.
    expect(out.unposi).toBe(null);
    expect(out.blank).toBe(null);
    expect(realErrors(errs)).toEqual([]);
  });

  test(app + ' a place with an apostrophe survives the round trip', async ({ page }) => {
    const errs = await boot(page, app);

    const out = await inScope(page, app, (scope, f, isA) => {
      // encodeURIComponent leaves an apostrophe alone, and the place travels
      // inside a single-quoted onclick attribute - so it is escaped by hand.
      if (isA) {
        scope.__seed({
          PLACES: [{ place:"O'Brien's Drift", latitude:-17.6, longitude:31.1, parent:null }],
          SALES: [
            { id:91, customer:'A Co', location:"O'Brien's Drift", litres:5000,
              fuel_type:'Diesel', delivery_date:'2026-12-11', status:'pending', delivered_at:null },
            { id:92, customer:'B Co', location:"O'Brien's Drift", litres:7000,
              fuel_type:'Diesel', delivery_date:'2026-12-12', status:'pending', delivered_at:null },
          ],
          BOARD: [], RUN: [],
        });
      } else {
        PLACES = [{ place:"O'Brien's Drift", latitude:-17.6, longitude:31.1, parent:null }];
        SALES = [
          { id:91, customer:'A Co', location:"O'Brien's Drift", litres:5000,
            fuel_type:'Diesel', delivery_date:'2026-12-11', status:'pending', delivered_at:null },
          { id:92, customer:'B Co', location:"O'Brien's Drift", litres:7000,
            fuel_type:'Diesel', delivery_date:'2026-12-12', status:'pending', delivered_at:null },
        ];
        BOARD = []; RUN = [];
      }
      const html = isA ? scope.__orderPopup("O'Brien's Drift")
        : orderPopupHTML(orderGroups().groups.find(x => x.place === "O'Brien's Drift"));
      // Pull the encoded place straight out of the markup and use it, the
      // way the browser would on a click.
      const m = html.match(/addOrderGroup\('([^']*)'\)/);
      const addG = isA ? scope.addOrderGroup : addOrderGroup;
      if (m) addG(m[1]);
      const R = isA ? scope.__run() : RUN;
      return { encoded: m && m[1], n: R.length, litres: R.reduce((a, s) => a + s.litres, 0) };
    });

    // A raw apostrophe here would have ended the attribute and broken the
    // button; %27 is why it does not.
    expect(out.encoded).not.toContain("'");
    expect(out.n).toBe(2);
    expect(out.litres).toBe(12000);
    expect(realErrors(errs)).toEqual([]);
  });

}

/* ================================================================== */

test('both copies of the map got the same change', async ({ page }) => {
  const seen = {};
  for (const app of APPS) {
    await page.goto(app);
    await page.waitForTimeout(2000);
    seen[app] = await page.evaluate(() => document.documentElement.innerHTML);
  }
  for (const app of APPS) {
    const src = seen[app];
    const P = isAdmin(app) ? 'LogisticsApp.' : '';
    expect(src).toContain('function addOrderStop(');
    expect(src).toContain('function siteForSale(');
    expect(src).toContain(P + 'addOrderStop(');
    expect(src).toContain(P + 'addOrderGroup(');
    expect(src).toContain(P + 'removeOrderGroup(');
    // The old site-id-keyed handlers are gone from both.
    expect(src).not.toContain("onchange=\"" + P + "setStopLitres('+s.site_id+'");
    // And the empty-run hint tells you orders work too.
    expect(src).toContain('Click a pin or an order');
  }
});
