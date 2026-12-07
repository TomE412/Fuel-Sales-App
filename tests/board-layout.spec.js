// The TV board rebuilt: one list at a time, a narrower right column, the
// board's own litres total in the header, and a WhatsApp button.
//
// What was wrong before:
//   * the delivered list had a panel of its own under the deliveries list,
//     taking a third of the column plus a header and a gap, so only 7 of 24
//     outstanding orders were on the wall
//   * the right column was 630px wide for four rep names, while customer
//     names in the orders truncated
//   * nothing in the right column could scroll and the year chart was set to
//     take all spare height, so on a busy day the leaderboard was pushed
//     clean off the bottom of the screen
//   * the reorder list asked for 12 rows and no more, hiding genuinely due
//     customers behind a number rather than behind the edge of the screen

const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

const FIXTURE = `
window.seedBoard = function(){
  var day = function(off){ var d=new Date(); d.setDate(d.getDate()+off);
    return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+
           String(d.getDate()).padStart(2,'0'); };
  var out = [];
  for (var i=1;i<=24;i++) out.push({
    id:i, customer:'Beitbridge Haulage and Logistics '+i, litres:12000, date:day(-1),
    deliveryDate:day(i%9), location:'Marondera', fuelType:'Diesel',
    rep: i%3===0 ? 'Munya Chikwanha' : (i%3===1 ? 'Tom Eager CW' : 'Carrie Watson'),
    rep_name:'x', delivered:false, notes:'', status:'pending',
    created_at:new Date(Date.now()-9e7).toISOString() });
  for (var j=101;j<=108;j++) out.push({
    id:j, customer:'Done Co '+j, litres:9000, date:day(-3), deliveryDate:day(-2),
    location:'Mutare', fuelType:'Diesel', rep:'Munya Chikwanha', rep_name:'x',
    delivered:true, delivered_at:new Date(Date.now()-9e7).toISOString(),
    notes:'', status:'delivered', created_at:new Date(Date.now()-9e8).toISOString() });
  allSales = out;
  ASSIGN = {}; FLEET = { vehicles:[], trailers:[], drivers:[], pumps:[], contractors:[] };
  lastKnownIds = new Set(allSales.map(function(s){ return String(s.id); }));
  isFirstLoad = false;
  renderAll();
};
`;

async function boot(page, w, h) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await page.setViewportSize({ width: w || 1920, height: h || 1080 });
  await page.goto('/dashboard/');
  await page.waitForTimeout(2300);
  await page.evaluate(fx => {
    (0, eval)(fx);
    // The board lives behind the sign-in screen; without this every check
    // below would be measuring a hidden page.
    document.getElementById('auth-wrap').classList.add('hidden');
    document.getElementById('dash-wrap').classList.add('active');
    seedBoard();
  }, FIXTURE);
  await page.waitForTimeout(350);
  return errs;
}

/* ============ the switch ============ */

test('the board opens on Upcoming with the delivered list put away', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => ({
    up: getComputedStyle(document.getElementById('week-list')).display,
    done: getComputedStyle(document.getElementById('delivered-list')).display,
    title: document.getElementById('board-title').textContent.trim(),
    upOn: document.getElementById('tab-up').classList.contains('on'),
    doneOn: document.getElementById('tab-done').classList.contains('on'),
    upCount: document.getElementById('week-count').textContent,
    doneCount: document.getElementById('delivered-count').textContent,
    panels: document.querySelectorAll('.col-left .panel').length,
  }));

  expect(out.done).toBe('none');
  expect(out.up).not.toBe('none');
  expect(out.title).toContain('soonest first');
  expect(out.upOn).toBe(true);
  expect(out.doneOn).toBe(false);
  // Plain numbers now - the litres have their own tile in the header.
  expect(out.upCount).toBe('24');
  expect(out.doneCount).toBe('8');
  // One panel, not two.
  expect(out.panels).toBe(1);
  expect(realErrors(errs)).toEqual([]);
});

test('switching shows the other list and nothing is re-fetched', async ({ page }) => {
  const errs = await boot(page);

  await page.click('#tab-done');
  let out = await page.evaluate(() => ({
    up: getComputedStyle(document.getElementById('week-list')).display,
    done: getComputedStyle(document.getElementById('delivered-list')).display,
    title: document.getElementById('board-title').textContent.trim(),
    rows: document.querySelectorAll('#delivered-list .order-row').length,
  }));
  expect(out.up).toBe('none');
  expect(out.done).not.toBe('none');
  expect(out.title).toContain('Delivered');
  expect(out.rows).toBe(8);

  // Both lists stay rendered, so a 30-second refresh landing while the
  // delivered list is open cannot yank it away.
  const stillThere = await page.evaluate(() => {
    renderAll();
    return {
      done: getComputedStyle(document.getElementById('delivered-list')).display,
      upRows: document.querySelectorAll('#week-list .order-row').length,
    };
  });
  expect(stillThere.done).not.toBe('none');
  expect(stillThere.upRows).toBe(24);

  await page.click('#tab-up');
  out = await page.evaluate(() => getComputedStyle(document.getElementById('week-list')).display);
  expect(out).not.toBe('none');
  expect(realErrors(errs)).toEqual([]);
});

test('the wall puts itself back on Upcoming when nobody is touching it', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(async () => {
    showBoard('done');
    const onDone = getComputedStyle(document.getElementById('delivered-list')).display !== 'none';
    // Wind the deadline back rather than waiting two real minutes.
    boardResetAt = Date.now() - 1;
    await new Promise(r => setTimeout(r, 5600));
    return { onDone, backOnUp: getComputedStyle(document.getElementById('week-list')).display !== 'none' };
  });

  expect(out.onDone).toBe(true);
  expect(out.backOnUp).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('touching the screen holds the delivered list open', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    showBoard('done');
    const before = boardResetAt;
    document.dispatchEvent(new Event('pointerdown'));
    return { before, after: boardResetAt, view: boardView };
  });

  // Any touch pushes the two minutes out again.
  expect(out.after).toBeGreaterThanOrEqual(out.before);
  expect(out.view).toBe('done');

  // Being on Upcoming arms no timer at all.
  const idle = await page.evaluate(() => { showBoard('up'); return boardResetAt; });
  expect(idle).toBe(0);
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the width ============ */

test('the right column is 340px and the orders take the rest', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    const w = el => Math.round(el.getBoundingClientRect().width);
    return {
      right: w(document.querySelector('.col-right')),
      left: w(document.querySelector('.col-left')),
      ordMid: w(document.querySelector('#week-list .ord-mid')),
      nameFits: (() => {
        const n = document.querySelector('#week-list .order-name');
        return n.scrollWidth <= n.clientWidth + 1;
      })(),
    };
  });

  expect(out.right).toBe(340);
  expect(out.left).toBeGreaterThan(1500);
  // Was 755px, which truncated "Beitbridge Haulage and Logistics".
  expect(out.ordMid).toBeGreaterThan(1000);
  expect(out.nameFits).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('eleven orders are on the wall instead of seven', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    const wk = document.getElementById('week-list');
    const row = wk.querySelector('.order-row');
    return {
      fit: Math.floor(wk.getBoundingClientRect().height / row.getBoundingClientRect().height),
      rowH: Math.round(row.getBoundingClientRect().height),
      scrolls: wk.scrollHeight > wk.clientHeight + 1,
    };
  });

  expect(out.fit).toBeGreaterThanOrEqual(11);
  // Nothing was shrunk to achieve it.
  expect(out.rowH).toBe(78);
  expect(out.scrolls).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the right column ============ */

test('the leaderboard is above the ripe list and can never be pushed off', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('.col-right .panel')];
    const titles = panels.map(p => p.querySelector('.ph-title').textContent.trim());
    const grow = panels.map(p => getComputedStyle(p).flexGrow);
    const col = document.querySelector('.col-right').getBoundingClientRect();
    const last = panels[2].getBoundingClientRect();
    return {
      titles, grow,
      bottomInside: Math.round(last.bottom) <= Math.round(col.bottom) + 1,
      ripeScrolls: getComputedStyle(document.getElementById('due-list')).overflowY,
      repRowH: Math.round(document.querySelector('#rep-list .rep-row').getBoundingClientRect().height),
    };
  });

  // The two fixed-size panels first, the one that varies last.
  expect(out.titles[0]).toContain('2026');
  expect(out.titles[1]).toContain('Leaderboard');
  expect(out.titles[2]).toContain('Ripe to ring');
  // Only the ripe panel grows; the other two are sized to their content, so
  // a long ripe list can no longer crush them.
  expect(out.grow[0]).toBe('0');
  expect(out.grow[1]).toBe('0');
  expect(out.grow[2]).toBe('1');
  expect(out.bottomInside).toBe(true);
  expect(out.ripeScrolls).toBe('auto');
  expect(out.repRowH).toBe(27);
  expect(realErrors(errs)).toEqual([]);
});

test('the ripe list asks for 40 and shows at least twenty of them', async ({ page }) => {
  const errs = await boot(page);

  const src = await page.evaluate(() => document.documentElement.innerHTML);
  expect(src).toContain('.limit(40)');
  expect(src).not.toContain('.limit(12)');

  // The panel's own height, measured against a real ripe row.
  const fit = await page.evaluate(() => {
    const el = document.getElementById('due-list');
    el.innerHTML = Array.from({ length: 40 }, (_, i) =>
      '<div class="ripe-row"><div class="meter"><i style="width:50%"></i><u></u>' +
      '<span>' + (120 - i) + '%</span></div><div class="ripe-nm">Customer ' + i +
      '</div><div class="ripe-dy">24d/21d</div><div class="ripe-lt">18k L</div></div>').join('');
    const row = el.querySelector('.ripe-row');
    return {
      rowH: Math.round(row.getBoundingClientRect().height),
      visible: Math.floor(el.getBoundingClientRect().height / row.getBoundingClientRect().height),
      litresFits: row.querySelector('.ripe-lt').scrollWidth <= row.querySelector('.ripe-lt').clientWidth + 1,
    };
  });

  expect(fit.rowH).toBe(29);
  expect(fit.visible).toBeGreaterThanOrEqual(20);
  expect(fit.litresFits).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('the switch is not wearing the alert designer clothes', async ({ page }) => {
  const errs = await boot(page);

  // .seg already belongs to the settings sheet further down the stylesheet
  // (flex:1, min-width:72px) and won, which stretched this switch across a
  // third of the panel header and left-aligned it.
  const out = await page.evaluate(() => {
    const ph = document.querySelector('.col-left .ph');
    const sw = ph.querySelector('.bswitch');
    const r = ph.getBoundingClientRect(), s = sw.getBoundingClientRect();
    return {
      usesOldName: !!ph.querySelector('.seg'),
      width: Math.round(s.width),
      rightAligned: Math.round(r.right - s.right) < 20,
      phHeight: Math.round(r.height),
    };
  });

  expect(out.usesOldName).toBe(false);
  expect(out.width).toBeLessThan(300);
  expect(out.rightAligned).toBe(true);
  expect(out.phHeight).toBeLessThan(45);
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the header ============ */

test('upcoming litres is the board’s own total, and the header fits', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    const hdr = document.querySelector('.header');
    const kids = [...hdr.children].map(c => c.getBoundingClientRect());
    const r = hdr.getBoundingClientRect();
    return {
      litres: document.getElementById('undel-litres').textContent,
      sub: document.getElementById('undel-sub').textContent,
      // 24 orders of 12,000 L
      expected: (24 * 12000).toLocaleString() + ' L',
      overflows: kids.some(k => k.top < r.top - 1 || k.bottom > r.bottom + 1),
      wa: !!document.querySelector('.wabtn'),
      waOpens: document.querySelector('.wabtn').getAttribute('onclick'),
      figFits: (() => { const f = document.getElementById('undel-litres');
        return f.scrollWidth <= f.clientWidth + 1; })(),
    };
  });

  expect(out.litres).toBe(out.expected);
  expect(out.sub).toBe('24 orders outstanding');
  // The right-hand block used to be 72px tall in a 64px header and hung over
  // the panel below it.
  expect(out.overflows).toBe(false);
  expect(out.wa).toBe(true);
  expect(out.waOpens).toContain('openDeliverySchedule');
  expect(out.figFits).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('the WhatsApp sheet offers the app, and refuses to truncate', async ({ page }) => {
  const errs = await boot(page);

  const out = await page.evaluate(() => {
    openDeliverySchedule();
    return {
      open: document.getElementById('schedm').classList.contains('on'),
      text: document.getElementById('sched-text').value.slice(0, 60),
      hasWa: !!document.getElementById('sched-wa'),
      copyLabel: document.getElementById('sched-copy').textContent.trim(),
    };
  });

  expect(out.open).toBe(true);
  expect(out.text).toContain('SKELSEE DELIVERY SCHEDULE');
  expect(out.hasWa).toBe(true);
  // Just "Copy" now - the green button beside it is the WhatsApp one.
  expect(out.copyLabel).toContain('Copy');
  expect(out.copyLabel).not.toContain('for WhatsApp');

  // 24 orders makes a message far past what a wa.me link carries. It must
  // say so rather than hand WhatsApp half a schedule.
  const refused = await page.evaluate(() => {
    let said = null;
    const realAlert = window.alert, realOpen = window.open;
    let opened = false;
    window.alert = m => { said = m; };
    window.open = () => { opened = true; return null; };
    openInWhatsApp();
    window.alert = realAlert; window.open = realOpen;
    return { said, opened, len: document.getElementById('sched-text').value.length };
  });

  expect(refused.len).toBeGreaterThan(1800);
  expect(refused.opened).toBe(false);
  expect(refused.said).toContain('too long');
  expect(refused.said).toContain('Copy');

  // A short one goes straight through.
  const sent = await page.evaluate(() => {
    document.getElementById('sched-text').value = 'SKELSEE: one load, 18,000 L';
    let url = null;
    const realOpen = window.open;
    window.open = u => { url = u; return null; };
    openInWhatsApp();
    window.open = realOpen;
    return url;
  });
  expect(sent).toContain('https://wa.me/?text=');
  expect(decodeURIComponent(sent)).toContain('18,000 L');
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the phone ============ */

test('on a phone nothing runs off the side and the rows get their room back', async ({ page }) => {
  const errs = await boot(page, 390, 844);

  const out = await page.evaluate(() => {
    const d = document.documentElement;
    return {
      sideways: d.scrollWidth > d.clientWidth,
      repH: Math.round(document.querySelector('#rep-list .rep-row').getBoundingClientRect().height),
      switchThere: !!document.querySelector('.bswitch'),
    };
  });

  expect(out.sideways).toBe(false);
  // Compressed for the wall, comfortable on a thumb.
  expect(out.repH).toBeGreaterThan(30);
  expect(out.switchThere).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});
