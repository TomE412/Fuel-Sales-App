// The admin app's Overview tab gets what the TV dashboard already had:
// a new order stays marked for thirty minutes, and the sound is whatever was
// chosen on the TV rather than a hard-coded chime.
//
// What was wrong before this change:
//   * the NEW pill was near-black and keyed off a Set held in memory, so a
//     page refresh wiped it and nothing looked new any more
//   * the chime was three notes written into the admin file, so picking a
//     doorbell, a voice note or silence on the TV changed nothing here
//
// The board render lives inside the OverviewApp IIFE where its state is
// private, so the row itself is checked through the source and the CSS, and
// the logic through the __freshLeft / __setAlert test hooks.

const { test, expect } = require('@playwright/test');
const { realErrors } = require('./known-noise');

/* Counts notes played and words spoken, without needing to hear anything.
   Installed before the page's own script runs. Same spy as the TV's
   alert-settings spec. */
const SPY = `
  window.__spy = { notes: [], spoken: [], clips: [] };
  (function(){
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      const realOsc = AC.prototype.createOscillator;
      AC.prototype.createOscillator = function(){
        const o = realOsc.call(this);
        const start = o.start.bind(o);
        o.start = function(t){ window.__spy.notes.push(Math.round(o.frequency.value)); return start(t); };
        return o;
      };
    }
    if (!window.speechSynthesis) window.speechSynthesis = {};
    window.speechSynthesis.speak = u => window.__spy.spoken.push(String(u && u.text || ''));
    window.speechSynthesis.cancel = () => {};
    window.speechSynthesis.getVoices = () => [];
    if (!window.SpeechSynthesisUtterance)
      window.SpeechSynthesisUtterance = function(t){ this.text = t; };
    const RealAudio = window.Audio;
    window.Audio = function(){
      const a = new RealAudio();
      Object.defineProperty(a, 'play', { value: function(){
        window.__spy.clips.push(String(a.src).slice(0, 40));
        return window.__clipFails ? Promise.reject(new Error('cannot play'))
                                  : Promise.resolve();
      }});
      return a;
    };
  })();
`;

async function boot(page, context) {
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 140)); });
  await context.addInitScript(SPY);
  await page.goto('/admin/');
  await page.waitForTimeout(2300);
  // Put the Overview on screen the way signing in does, so anything measured
  // below is measured on a section that is actually displayed.
  await page.evaluate(() => {
    document.getElementById('admin-shell').classList.add('active');
    document.getElementById('sec-overview').classList.add('active');
  });
  return errs;
}

const spy = page => page.evaluate(() => window.__spy);
const reset = page => page.evaluate(() => {
  window.__spy.notes = []; window.__spy.spoken = []; window.__spy.clips = [];
  window.__clipFails = false;
});

/* ============ the thirty-minute highlight ============ */

test('the highlight is worked out from created_at, not from this session', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => {
    const at = mins => new Date(Date.now() - mins * 60000).toISOString();
    const f = m => OverviewApp.__freshLeft({ created_at: at(m) });
    return {
      justIn:   f(0),
      tenMins:  f(10),
      lastMin:  f(29.5),
      pastIt:   f(31),
      wayPast:  f(1440),
      noStamp:  OverviewApp.__freshLeft({ created_at: null }),
      noSale:   OverviewApp.__freshLeft(null),
      rubbish:  OverviewApp.__freshLeft({ created_at: 'not a date' }),
      clockAhead: f(-20),
    };
  });

  expect(out.justIn).toBe(30);
  expect(out.tenMins).toBe(20);
  // The last minute of the window still counts.
  expect(out.lastMin).toBe(1);
  // Past the window, and far past it, is not new.
  expect(out.pastIt).toBe(null);
  expect(out.wayPast).toBe(null);
  // No stamp is NOT new - better plain than permanently red.
  expect(out.noStamp).toBe(null);
  expect(out.noSale).toBe(null);
  expect(out.rubbish).toBe(null);
  // A phone or server clock running fast must not hold a row red for hours.
  expect(out.clockAhead).toBe(null);
  expect(realErrors(errs)).toEqual([]);
});

test('the row is drawn from the minutes left, and the old session pill is gone', async ({ page, context }) => {
  const errs = await boot(page, context);
  const src = await page.evaluate(() => document.documentElement.innerHTML);

  // The row takes .fresh and the pill counts down.
  expect(src).toContain("order-row${freshMins ? ' fresh' : ''}");
  expect(src).toContain('const freshMins = freshLeft(s);');
  expect(src).toContain('NEW \\u00b7 ${freshMins}m');
  // The pill that a refresh wiped.
  expect(src).not.toContain('const isNew = !lastKnownIds.has(String(s.id))');
  expect(src).not.toContain('<span class="pill p-new">NEW</span>');
  expect(realErrors(errs)).toEqual([]);
});

test('a fresh row is tinted red with a red left edge and a red pill', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => {
    const host = document.getElementById('week-list');
    host.innerHTML =
      '<div class="order-row fresh" id="t-fresh">' +
      '<div class="order-name">Border Timbers<span class="pill p-new" id="t-pill">NEW &middot; 26m</span></div></div>' +
      '<div class="order-row" id="t-plain"><div class="order-name">Old Co</div></div>';
    const f = getComputedStyle(document.getElementById('t-fresh'));
    const p = getComputedStyle(document.getElementById('t-plain'));
    const pill = getComputedStyle(document.getElementById('t-pill'));
    const nm = getComputedStyle(document.querySelector('#t-fresh .order-name'));
    return { freshBg: f.backgroundColor, freshBar: f.boxShadow,
             plainBg: p.backgroundColor, plainBar: p.boxShadow,
             pillBg: pill.backgroundColor, name: nm.color };
  });

  // --red-light #FCEBEB, and the inset bar in --red #D4180A.
  expect(out.freshBg).toBe('rgb(252, 235, 235)');
  expect(out.freshBar).toContain('rgb(212, 24, 10)');
  expect(out.freshBar).toContain('inset');
  // An ordinary row is untouched.
  expect(out.plainBg).not.toBe('rgb(252, 235, 235)');
  expect(out.plainBar === 'none' || out.plainBar === '').toBe(true);
  // The pill is red now, not the old near-black --text.
  expect(out.pillBg).toBe('rgb(212, 24, 10)');
  expect(out.name).toBe('rgb(163, 45, 45)');   // --red-dark
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the sound ============ */

test('the hard-coded three-note chime is gone, replaced by the chosen alert', async ({ page, context }) => {
  const errs = await boot(page, context);
  const src = await page.evaluate(() => document.documentElement.innerHTML);

  // The chime that ignored the TV settings.
  expect(src).not.toContain('[880,660,880].forEach');
  expect(src).toContain('playAlert(s);');
  expect(src).toContain("sb.from('alert_settings').select('*').eq('id', 1)");
  // And it is loaded at start-up, after sb is set.
  expect(src).toContain('loadAlertSettings();');
  expect(realErrors(errs)).toEqual([]);
});

test('the header shows the sound state and a gear that opens the volume sheet', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => ({
    pill:   (document.getElementById('snd-warn') || {}).textContent || null,
    gear:   !!document.querySelector('#sec-overview .gearbtn'),
    opens:  (document.querySelector('#sec-overview .gearbtn') || {}).outerHTML || '',
    sheetHidden: !document.getElementById('sndm').classList.contains('show'),
    fns: ['openSound','closeSound','setVolumePct','testAlert']
            .every(k => typeof OverviewApp[k] === 'function'),
  }));

  // Until somebody touches the page a browser makes no sound at all, and the
  // header has to say so - a silence you cannot see is the worst kind.
  expect(out.pill).toContain('Tap once for sound');
  expect(out.gear).toBe(true);
  expect(out.opens).toContain('OverviewApp.openSound()');
  expect(out.sheetHidden).toBe(true);
  expect(out.fns).toBe(true);
  expect(realErrors(errs)).toEqual([]);
});

test('the volume sheet opens, shows this screen only, and says what will play', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => {
    OverviewApp.__setAlert({ kind: 'chime', preset: 'doorbell', repeats: 2, say_detail: true });
    OverviewApp.openSound();
    return {
      shown: document.getElementById('sndm').classList.contains('show'),
      vol:   document.getElementById('alert-vol').value,
      label: document.getElementById('vol-val').textContent,
      what:  document.getElementById('snd-what').textContent,
      // The sheet is outside #sec-overview, so its pill needs its own rule.
      pillStyled: getComputedStyle(document.getElementById('snd-state')).borderTopLeftRadius,
    };
  });

  expect(out.shown).toBe(true);
  expect(out.vol).toBe('60');
  expect(out.label).toBe('60%');
  // Named in plain words, so nobody has to guess what the screen will do.
  expect(out.what).toContain('Doorbell');
  expect(out.what).toContain('2');
  expect(out.what).toContain('read out');
  // And it says where to change it for everyone.
  expect(out.what).toContain('TV dashboard');
  expect(out.pillStyled).not.toBe('0px');
  expect(realErrors(errs)).toEqual([]);
});

test('volume is this screen only and does not touch the TV dashboard level', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => {
    localStorage.setItem('dash_alert_volume', '85');
    OverviewApp.setVolumePct(25);
    return {
      mine: localStorage.getItem('admin_alert_volume'),
      tv:   localStorage.getItem('dash_alert_volume'),
      label: document.getElementById('vol-val').textContent,
    };
  });

  expect(out.mine).toBe('25');
  // localStorage is shared across the whole site, so admin must have its own
  // key or setting the level on a phone would reset the wall display.
  expect(out.tv).toBe('85');
  expect(out.label).toBe('25%');
  expect(realErrors(errs)).toEqual([]);
});

test('each kind of alert plays what it says it will', async ({ page, context }) => {
  const errs = await boot(page, context);
  // A single ping.
  await reset(page);
  await page.evaluate(() => { OverviewApp.__setAlert({ kind:'chime', preset:'ping' }); OverviewApp.testAlert(); });
  await page.waitForTimeout(300);
  expect((await spy(page)).notes).toEqual([880]);

  // The three-tone chime.
  await reset(page);
  await page.evaluate(() => { OverviewApp.__setAlert({ kind:'chime', preset:'chime' }); OverviewApp.testAlert(); });
  await page.waitForTimeout(300);
  expect((await spy(page)).notes).toEqual([880, 660, 880]);

  // Silence is silence - the red highlight only.
  await reset(page);
  await page.evaluate(() => { OverviewApp.__setAlert({ kind:'silent' }); OverviewApp.testAlert(); });
  await page.waitForTimeout(300);
  let s = await spy(page);
  expect(s.notes).toEqual([]);
  expect(s.spoken).toEqual([]);

  // Reading the order out.
  await reset(page);
  await page.evaluate(() => { OverviewApp.__setAlert({ kind:'speak' }); OverviewApp.testAlert(); });
  await page.waitForTimeout(300);
  s = await spy(page);
  expect(s.notes).toEqual([]);
  expect(s.spoken.join(' ')).toContain('Test customer');

  expect(realErrors(errs)).toEqual([]);
});

test('a recording this screen cannot play becomes a chime, never silence', async ({ page, context }) => {
  const errs = await boot(page, context);

  // It plays.
  await reset(page);
  await page.evaluate(() => {
    OverviewApp.__setAlert({ kind:'voice', preset:'chime', clip:'data:audio/webm;base64,AAAA', clip_ms:1200 });
    OverviewApp.testAlert();
  });
  await page.waitForTimeout(400);
  let s = await spy(page);
  expect(s.clips.length).toBe(1);
  expect(s.notes).toEqual([]);

  // The same recording in a format this screen cannot play.
  await reset(page);
  await page.evaluate(() => {
    window.__clipFails = true;
    OverviewApp.__setAlert({ kind:'voice', preset:'chime', clip:'data:audio/webm;base64,BBBB', clip_ms:1200 });
    OverviewApp.testAlert();
  });
  await page.waitForTimeout(400);
  s = await spy(page);
  expect(s.clips.length).toBe(1);
  // A format problem must not become silence.
  expect(s.notes).toEqual([880, 660, 880]);
  // And the sheet says so rather than leaving it a mystery.
  const what = await page.evaluate(() => document.getElementById('snd-what').textContent);
  expect(what).toContain('cannot play that recording');
  expect(realErrors(errs)).toEqual([]);
});

test('sliding the volume to zero silences this screen and the header says so', async ({ page, context }) => {
  const errs = await boot(page, context);

  await reset(page);
  const pill = await page.evaluate(() => {
    OverviewApp.setVolumePct(0);
    OverviewApp.__setAlert({ kind:'chime', preset:'chime' });
    OverviewApp.testAlert();
    return document.getElementById('snd-warn').textContent;
  });
  await page.waitForTimeout(300);

  expect((await spy(page)).notes).toEqual([]);
  // Silenced on purpose must not look like silenced by accident.
  expect(pill).toContain('Sound off on this screen');
  expect(realErrors(errs)).toEqual([]);
});

/* ============ the banner ============ */

test('the banner sits outside the Overview section so other tabs still see it', async ({ page, context }) => {
  const errs = await boot(page, context);

  const out = await page.evaluate(() => {
    const b = document.getElementById('alert-banner');
    // Overview keeps refreshing whichever tab is showing, so the alert can
    // fire while somebody is on Accounts. Inside the section the banner would
    // be display:none and they would hear a chime with nothing on screen.
    document.getElementById('sec-overview').classList.remove('active');
    b.classList.add('show');
    const cs = getComputedStyle(b);
    return { inSection: !!b.closest('#sec-overview'), display: cs.display, pos: cs.position };
  });

  expect(out.inSection).toBe(false);
  expect(out.display).toBe('flex');
  // position:fixed is why moving it changes no layout.
  expect(out.pos).toBe('fixed');
  expect(realErrors(errs)).toEqual([]);
});
