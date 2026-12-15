// ops-dashboard.html is the OLD address of the TV board, kept deliberately
// so anyone's bookmark or home-screen icon still works. It holds no keys,
// no queries and no data - it only forwards to /dashboard/.
//
// Which means its security is entirely inherited: it is safe exactly as
// long as the page it lands on is. That is not a thing to assume, so this
// test follows the redirect the whole way and checks what a stranger ends
// up looking at.
const { test, expect } = require('@playwright/test');

test('the old ops-dashboard address lands on the secured board', async ({ browser }) => {
  const ctx = await browser.newContext();          // no session, no storage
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

  await page.goto('/ops-dashboard.html');
  await page.waitForTimeout(6000);                 // let the redirect run

  const state = await page.evaluate(() => {
    const vis = (el) => {
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
    };
    const board = document.getElementById('dash-wrap');
    return {
      path: location.pathname,
      passwordBoxes: [...document.querySelectorAll('input[type=password]')].filter(vis).length,
      boardVisible: !!(board && board.classList.contains('active')),
      text: (document.body.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    };
  });

  const leaked = dataCalls.filter(c => c.status === 200 && typeof c.rows === 'number' && c.rows > 0);
  console.log(JSON.stringify({ state, dataCalls, leaked }, null, 1));

  // It must actually arrive at the dashboard, not sit on the redirect page.
  expect(state.path).toMatch(/\/dashboard\/$/);
  // And what it arrives at must be the login, not the board.
  expect(state.passwordBoxes, 'no login was shown').toBeGreaterThan(0);
  expect(state.boardVisible, 'the board was on show to a stranger').toBe(false);
  expect(leaked, 'the old address served data to a stranger').toEqual([]);
});
