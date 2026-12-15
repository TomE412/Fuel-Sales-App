// Security regression tests: a rep has a VALID account, so "is there a
// login screen" proves nothing. These check what happens AFTER a rep signs
// in to a page that was never meant for them.
//
// The logistics map case is why this file exists: its sign-in box said
// "ops / admin sign in" but nothing checked the role, so a rep got the
// whole customer book. Found 15 Dec 2026 by running exactly this test.
const { test, expect } = require('@playwright/test');

const EMAIL = process.env.TEST_REP_EMAIL || 'test-rep@skelsee.co.zw';
const PASS  = process.env.TEST_REP_PASSWORD || '123456';

const DOORS = [
  { name: 'Accounts',      url: '/accounts/',               email: '#acc-email',  pw: '#acc-password',  btn: 'button:has-text("Sign in")' },
  { name: 'Ops planner',   url: '/ops/',                    email: '#em',         pw: '#pw',            btn: 'button:has-text("Sign in")' },
  { name: 'Ops dashboard', url: '/dashboard/',              email: '#dash-email', pw: '#dash-password', btn: 'button:has-text("Sign in")' },
  { name: 'Logistics map', url: '/logistics-map-live.html', email: '#email',      pw: '#password',      btn: '#loginBtn' },
];

for (const d of DOORS) {
  test(`a rep is refused at: ${d.name}`, async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();

    const dataCalls = [];
    page.on('response', async (res) => {
      const u = res.url();
      if (!/supabase\.co\/rest\/v1\//.test(u)) return;
      let rows = null;
      try { const b = await res.json(); rows = Array.isArray(b) ? b.length : (b ? 1 : 0); }
      catch { rows = 'unreadable'; }
      dataCalls.push({ table: (u.split('/rest/v1/')[1]||'').split('?')[0], status: res.status(), rows });
    });

    await page.goto(d.url);
    await page.waitForSelector(d.email, { timeout: 20000 });
    await page.fill(d.email, EMAIL);
    await page.fill(d.pw, PASS);
    await page.click(d.btn);
    await page.waitForTimeout(9000);

    const after = await page.evaluate(() => {
      const vis = (el) => {
        const s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
      };
      return {
        stillAtLogin: [...document.querySelectorAll('input[type=password]')].filter(vis).length > 0,
        text: (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      };
    });

    // `profiles` is the role lookup itself — reading your OWN profile row is
    // how the refusal gets decided, so it is not a leak. Anything else is.
    const leaked = dataCalls.filter(c =>
      c.status === 200 && typeof c.rows === 'number' && c.rows > 0 && c.table !== 'profiles');

    console.log(JSON.stringify({
      door: d.name,
      heldAtTheDoor: after.stillAtLogin,
      onScreen: after.text,
      businessDataServed: leaked.map(r => r.table + ': ' + r.rows + ' rows'),
    }, null, 1));

    expect(leaked, `${d.name} served business data to a rep`).toEqual([]);
    expect(after.stillAtLogin, `${d.name} let a rep past the login`).toBe(true);
  });
}
