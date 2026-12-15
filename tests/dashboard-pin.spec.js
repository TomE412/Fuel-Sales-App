const { test, expect } = require('@playwright/test');

// The Overview board hangs on a wall and stays signed in for months, so
// "there is a session" has never been the same thing as "the right person
// is standing here". These guard the PIN that now sits in between.

const STATE = () => ({
  auth: document.getElementById('auth-wrap') &&
        !document.getElementById('auth-wrap').classList.contains('hidden'),
  lock: document.getElementById('lock-screen')?.classList.contains('active'),
  board: document.getElementById('dash-wrap')?.classList.contains('active'),
  // Can the board actually be READ while the lock is up?
  boardCovered: (() => {
    const l = document.getElementById('lock-screen');
    if (!l || !l.classList.contains('active')) return null;
    const cs = getComputedStyle(l);
    return cs.position === 'fixed' && Number(cs.zIndex) >= 200 &&
           cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
  })()
});

test('a stranger with no session still gets email and password', async ({ page }) => {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  await page.goto('/dashboard/');
  await page.waitForTimeout(3000);
  const out = await page.evaluate(STATE);
  console.log(JSON.stringify(out));
  expect(out.auth).toBe(true);
  expect(out.lock).toBe(false);
  expect(out.board).toBe(false);
  expect(errs).toEqual([]);
});

test('the lock screen exists and covers the board completely', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(() => {
    DASH_USER = { id: 'u-test' };
    DASH_WHO = 'Marshal Mukombochoto';
    showLockScreen();
    const l = document.getElementById('lock-screen');
    const cs = getComputedStyle(l);
    return {
      active: l.classList.contains('active'),
      position: cs.position, zIndex: cs.zIndex, display: cs.display,
      prompt: document.getElementById('lock-user').textContent,
      keys: document.querySelectorAll('.lock-key').length
    };
  });
  console.log(JSON.stringify(out, null, 1));
  expect(out.active).toBe(true);
  expect(out.position).toBe('fixed');
  expect(Number(out.zIndex)).toBeGreaterThanOrEqual(200);
  expect(out.keys).toBe(12);                      // 0-9, CLR, delete
  expect(out.prompt).toContain('Marshal');        // says whose PIN it wants
});

test('the right PIN unlocks, the wrong one does not', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(async () => {
    DASH_USER = { id: 'u-test2' };
    localStorage.setItem('pin_u-test2', '481920');
    localStorage.removeItem('dash_lock_until');
    localStorage.removeItem('dash_lock_attempts');
    fetchData = async () => {};          // don't hit the network in a test

    showLockScreen();
    for (const d of ['1','2','3','4','5','6']) lockKey(d);   // the old default
    await new Promise(r => setTimeout(r, 400));
    const afterWrong = document.getElementById('lock-screen').classList.contains('active');
    const errText = document.getElementById('lock-err').textContent;

    for (const d of ['4','8','1','9','2','0']) lockKey(d);   // the real one
    await new Promise(r => setTimeout(r, 400));
    return { afterWrong, errText,
             afterRight: document.getElementById('lock-screen').classList.contains('active') };
  });
  console.log(JSON.stringify(out, null, 1));
  expect(out.afterWrong).toBe(true);              // still locked
  expect(out.errText).toContain('attempts remaining');
  expect(out.afterRight).toBe(false);             // opened
});

test('five wrong tries locks the keypad for 30 seconds', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(async () => {
    DASH_USER = { id: 'u-test3' };
    localStorage.setItem('pin_u-test3', '999999');
    localStorage.removeItem('dash_lock_until');
    localStorage.removeItem('dash_lock_attempts');
    fetchData = async () => {};
    showLockScreen();
    for (let i = 0; i < 5; i++) {
      for (const d of ['1','1','1','1','1','1']) lockKey(d);
      await new Promise(r => setTimeout(r, 180));
    }
    const until = parseInt(localStorage.getItem('dash_lock_until') || '0');
    // keys must now do nothing at all
    for (const d of ['9','9','9','9','9','9']) lockKey(d);
    // the countdown repaints on a 500ms interval, so give it one tick
    await new Promise(r => setTimeout(r, 800));
    return {
      lockedOut: until > Date.now(),
      secs: Math.round((until - Date.now()) / 1000),
      stillLocked: document.getElementById('lock-screen').classList.contains('active'),
      timer: document.getElementById('lock-timer').textContent
    };
  });
  console.log(JSON.stringify(out, null, 1));
  expect(out.lockedOut).toBe(true);
  expect(out.secs).toBeGreaterThan(20);
  expect(out.stillLocked).toBe(true);
  expect(out.timer).toContain('try again in');
});

test('the lock button puts the board away on demand', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(() => {
    DASH_USER = { id: 'u-test4' };
    hideLockScreen();
    const beforeLock = document.getElementById('lock-screen').classList.contains('active');
    lockNow();
    return { beforeLock, afterLock: document.getElementById('lock-screen').classList.contains('active'),
             buttonOnPage: !!document.querySelector('[onclick="lockNow()"]') };
  });
  console.log(JSON.stringify(out));
  expect(out.beforeLock).toBe(false);
  expect(out.afterLock).toBe(true);
  expect(out.buttonOnPage).toBe(true);
});

test('settings warns while the PIN is still the default', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(() => {
    DASH_USER = { id: 'u-test5' };
    DASH_WHO = 'Marshal Mukombochoto';
    localStorage.setItem('pin_u-test5', '123456');
    renderPinState();
    const warned = document.getElementById('pin-state').textContent;

    document.getElementById('new-pin').value = '246810';
    document.getElementById('confirm-pin').value = '246810';
    changeDashPin();
    return { warned, after: document.getElementById('pin-state').textContent,
             msg: document.getElementById('pin-msg').textContent,
             stored: localStorage.getItem('pin_u-test5') };
  });
  console.log(JSON.stringify(out, null, 1));
  expect(out.warned).toContain('Still set to 123456');
  expect(out.stored).toBe('246810');
  expect(out.after).toContain('Marshal');
  expect(out.msg).toContain('changed');
});

test('a new PIN must be six digits, match, and not be the default', async ({ page }) => {
  await page.goto('/dashboard/');
  await page.waitForTimeout(2500);
  const out = await page.evaluate(() => {
    DASH_USER = { id: 'u-test6' };
    const tryPin = (a, b) => {
      document.getElementById('new-pin').value = a;
      document.getElementById('confirm-pin').value = b;
      changeDashPin();
      return document.getElementById('pin-msg').textContent;
    };
    return {
      tooShort: tryPin('123', '123'),
      mismatch: tryPin('246810', '246811'),
      isDefault: tryPin('123456', '123456'),
      letters: tryPin('abcdef', 'abcdef'),
      stored: localStorage.getItem('pin_u-test6')
    };
  });
  console.log(JSON.stringify(out, null, 1));
  expect(out.tooShort).toContain('exactly 6 digits');
  expect(out.mismatch).toContain('do not match');
  expect(out.isDefault).toContain('other than 123456');
  expect(out.letters).toContain('exactly 6 digits');
  expect(out.stored).toBeNull();          // nothing bad was ever saved
});
