// Measure what each app ACTUALLY downloads from Supabase on one load.
// Egress is billed on the compressed bytes that cross the wire, so the
// content-length header is the number that matters, not the decoded JSON.
const { test } = require('@playwright/test');

const E = process.env.TEST_ADMIN_EMAIL || 'test-admin@skelsee.co.zw';
const P = process.env.TEST_ADMIN_PASSWORD || '123456';

const APPS = [
  { name: 'Rep sales app',  url: '/', email: '#auth-email', pw: '#auth-password', btn: null },
  { name: 'Admin app',      url: '/admin/',                  email: '#auth-email', pw: '#auth-password', btn: '#auth-btn' },
  { name: 'Accounts',       url: '/accounts/',               email: '#acc-email',  pw: '#acc-password',  btn: 'button:has-text("Sign in")' },
  { name: 'Ops planner',    url: '/ops/',                    email: '#em',         pw: '#pw',            btn: 'button:has-text("Sign in")' },
  { name: 'Ops dashboard',  url: '/dashboard/',              email: '#dash-email', pw: '#dash-password', btn: 'button:has-text("Sign in")' },
  { name: 'Logistics map',  url: '/logistics-map-live.html', email: '#email',      pw: '#password',      btn: '#loginBtn' },
];

for (const a of APPS) {
  test(`egress on one load: ${a.name}`, async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    const byTable = {};
    page.on('response', async (res) => {
      const u = res.url();
      if (!/supabase\.co\/rest\/v1\//.test(u)) return;
      const table = (u.split('/rest/v1/')[1] || '').split('?')[0];
      const h = await res.allHeaders().catch(() => ({}));
      let wire = Number(h['content-length'] || 0);
      let rows = null, decoded = 0;
      try {
        const buf = await res.body();
        decoded = buf.length;
        if (!wire) wire = decoded;              // not reported: fall back
        const b = JSON.parse(buf.toString());
        rows = Array.isArray(b) ? b.length : 1;
      } catch { /* non-JSON or already consumed */ }
      const t = byTable[table] || (byTable[table] = { calls: 0, wire: 0, decoded: 0, rows: 0 });
      t.calls++; t.wire += wire; t.decoded += decoded; t.rows += (rows || 0);
    });

    await page.goto(a.url);
    await page.waitForSelector(a.email, { timeout: 20000 });
    await page.fill(a.email, E);
    await page.fill(a.pw, P);
    // The rep app has no submit button wired by id — it signs in on Enter.
    if (a.btn) await page.click(a.btn);
    else await page.getByRole('button', { name: /sign in/i }).first().click();
    // Long enough for the first full load to settle, before any polling.
    await page.waitForTimeout(15000);

    const rankedList = Object.entries(byTable)
      .map(([table, t]) => ({ table, ...t }))
      .sort((x, y) => y.wire - x.wire);
    const totalWire = rankedList.reduce((s, r) => s + r.wire, 0);

    console.log(JSON.stringify({
      app: a.name,
      totalKBperLoad: +(totalWire / 1024).toFixed(1),
      biggest: rankedList.slice(0, 8).map(r =>
        `${r.table}: ${(r.wire/1024).toFixed(1)} kB wire, ${r.rows} rows, ${r.calls} call(s)`),
    }, null, 1));
  });
}
