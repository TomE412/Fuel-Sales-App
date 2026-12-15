// Security audit: can a stranger with no account see anything?
//
// This deliberately does NOT read the source for auth code. Reading code
// proves a login EXISTS, not that it BLOCKS. The only evidence that counts
// is opening each page with a clean browser and no session, and recording
// what renders and what data comes back over the wire.
const { test, expect } = require('@playwright/test');

const PAGES = [
  { name: 'Rep sales app',  url: '/' },
  { name: 'Admin app',      url: '/admin/' },
  { name: 'Accounts',       url: '/accounts/' },
  { name: 'Ops planner',    url: '/ops/' },
  { name: 'Ops dashboard',  url: '/dashboard/' },
  { name: 'Events',         url: '/events/' },
  { name: 'Logistics map',  url: '/logistics-map-live.html' },
];

// Deleted 15 Dec 2026 after the security review. /reports/ had no login at
// all and pointed at a Supabase project that no longer exists; /test/ was a
// five-month-old copy of the rep app (v16 vs v34 live) wired to the LIVE
// database. Neither was linked from anywhere, but the repo is public, so
// the URLs were discoverable from the GitHub file list. This guard is here
// so a stray re-upload is caught by the suite rather than by a stranger.
const DELETED = ['/reports/', '/test/'];

for (const p of PAGES) {
  test(`stranger sees no data: ${p.name}`, async ({ browser }) => {
    // A brand-new context every time: no stored session, no localStorage.
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    // Record every Supabase data call and how many rows it handed back.
    const dataCalls = [];
    page.on('response', async (res) => {
      const u = res.url();
      if (!/supabase\.co\/rest\/v1\//.test(u)) return;
      let rows = null;
      try {
        const body = await res.json();
        rows = Array.isArray(body) ? body.length : (body ? 1 : 0);
      } catch { rows = 'unreadable'; }
      dataCalls.push({
        table: (u.split('/rest/v1/')[1] || '').split('?')[0],
        status: res.status(),
        rows,
      });
    });

    await page.goto(p.url);
    // Give startup, any session check and any auto-fetch time to finish.
    await page.waitForTimeout(6000);

    const seen = await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
        return el.getBoundingClientRect().height > 0;
      };
      // Any visible password box = a login is being asked for.
      const pw = [...document.querySelectorAll('input[type=password]')].filter(vis);
      // Any visible PIN keypad.
      const pin = [...document.querySelectorAll('.lock-key,.pin-key,.keypad button')].filter(vis);
      // How much readable text is on screen, as a rough "is content showing".
      const text = (document.body.innerText || '').trim();
      return {
        passwordBoxes: pw.length,
        pinKeys: pin.length,
        textChars: text.length,
        firstWords: text.replace(/\s+/g, ' ').slice(0, 160),
        tableRows: document.querySelectorAll('table tbody tr, .row, .card').length,
      };
    });

    const leaked = dataCalls.filter(c => c.status === 200 && typeof c.rows === 'number' && c.rows > 0);

    console.log(JSON.stringify({
      page: p.name, url: p.url, seen, dataCalls, leaked,
    }, null, 1));

    // The one assertion that matters: a stranger pulled no rows out of the
    // database. Everything else above is evidence for the report.
    expect(leaked, `${p.name} returned data to a stranger`).toEqual([]);
  });
}

test('the deleted unguarded pages have not come back', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const found = [];
  for (const url of DELETED) {
    const res = await page.goto(url, { waitUntil: 'commit' }).catch(() => null);
    const status = res ? res.status() : 'no response';
    console.log(JSON.stringify({ url, status }));
    if (res && res.status() === 200) found.push(url + ' is serving again');
  }
  expect(found, 'a deleted unguarded page is back on the site').toEqual([]);
});
