// Road routing — the run builder must follow real roads, not draw a straight
// line between the stops.
//
// This has broken twice now, both times because the routing service's address
// changed underneath the app rather than because of anything in this repo.
// The browser reports every cross-origin failure as a bare "Failed to fetch",
// so the symptom is always the same silent slide back to straight lines. The
// first two tests are offline and catch a stale URL in the source; the live
// ones actually call the service and insist on a real road answer.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const EMAIL = process.env.TEST_ADMIN_EMAIL;
const PASSWORD = process.env.TEST_ADMIN_PASSWORD;

const APPS = [
  { name: 'ops', file: 'ops/index.html' },
  { name: 'admin', file: 'admin/index.html' },
];

// ---------------------------------------------------------------- source
// No browser needed: a dead address is visible in the file.
for (const app of APPS) {
  test(`${app.name} calls the routing service at its current address`, () => {
    const src = fs.readFileSync(path.join(__dirname, '..', app.file), 'utf8');

    // The retired host must not be what gets called. It may still be named in
    // a comment explaining the move, so look only at live code.
    const live = src.replace(/^\s*\/\/.*$/gm, '');
    expect(live, 'still calling the retired api.openrouteservice.org host')
      .not.toContain('api.openrouteservice.org');

    expect(src).toContain(
      "const ORS_URL='https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson'");
    expect(src).toContain('fetch(ORS_URL,{');
  });
}

test('a routing failure names the address it could not reach', () => {
  // "Failed to fetch" on its own tells nobody anything. The note under the
  // cost panel is the only place this ever surfaces, so it has to be useful.
  for (const app of APPS) {
    const src = fs.readFileSync(path.join(__dirname, '..', app.file), 'utf8');
    expect(src, `${app.name} swallows the host name on a network failure`)
      .toContain("throw new Error('could not reach '+ORS_URL.split('/')[2]);");
  }
});

// ------------------------------------------------------------------ live
// Needs the real key out of app_settings, so it needs a login.
test.describe('the real service answers', () => {
  test.skip(!EMAIL || !PASSWORD, 'TEST_ADMIN_EMAIL / TEST_ADMIN_PASSWORD not set');

  test('the stored key gets a road route back, not an error', async ({ page }) => {
    test.setTimeout(60000);
    await page.goto('/admin/');
    await page.fill('#auth-email', EMAIL);
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-btn');
    await expect(page.locator('#admin-shell')).toHaveClass(/active/, { timeout: 20000 });

    const out = await page.evaluate(async () => {
      const { data } = await sb.from('app_settings').select('ors_key').eq('id', 1).maybeSingle();
      const key = data && data.ors_key;
      if (!key) return { skipped: 'no key stored' };

      // Harare depot out to Bindura and back.
      const coords = [[31.0335, -17.8252], [31.3333, -17.3], [31.0335, -17.8252]];
      const url = 'https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': String(key), 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: coords, radiuses: coords.map(() => 20000), continue_straight: false }),
      });
      if (!res.ok) return { status: res.status, body: (await res.text()).slice(0, 300) };
      const gj = await res.json();
      return {
        status: 200,
        km: gj.features?.[0]?.properties?.summary?.distance / 1000,
        mins: gj.features?.[0]?.properties?.summary?.duration / 60,
        points: gj.features?.[0]?.geometry?.coordinates?.length || 0,
      };
    });

    if (out.skipped) test.skip(true, out.skipped);

    expect(out.status, `routing service said: ${out.body || ''}`).toBe(200);

    // A straight line out and back is about 125 km. Real roads are longer,
    // and the answer must be a drawn line, not two end points.
    expect(out.km).toBeGreaterThan(130);
    expect(out.km).toBeLessThan(400);
    expect(out.mins).toBeGreaterThan(60);
    expect(out.points).toBeGreaterThan(100);
  });

  test('the cost panel ends up on "real roads" with a stop in the run', async ({ page }) => {
    test.setTimeout(90000);
    await page.goto('/admin/');
    await page.fill('#auth-email', EMAIL);
    await page.fill('#auth-password', PASSWORD);
    await page.click('#auth-btn');
    await expect(page.locator('#admin-shell')).toHaveClass(/active/, { timeout: 20000 });
    await page.locator('.admin-tab', { hasText: 'Logistics' }).click();
    await expect(page.locator('#sec-logistics')).toHaveClass(/active/);

    // Wait for the map to be live, then drop one stop into the run through
    // the app's own code path. The stop is seeded rather than hunted for on
    // the map, so the distance asserted below is the same every run; the
    // depot it routes from is the real one, loaded at sign-in.
    await page.waitForFunction(() => {
      try { return !!(LogisticsApp.__seed && LogisticsApp.__run); }
      catch (e) { return false; }
    }, null, { timeout: 20000 });

    const placed = await page.evaluate(() => {
      LogisticsApp.__seed({ BOARD: [{
        site_id: 90001, name: 'Routing check', place: 'Bindura',
        lat: -17.3, lng: 31.3333, avg_litres: 20000,
      }], RUN: [] });
      LogisticsApp.addStop(90001);
      return { stops: LogisticsApp.__run().length };
    });
    expect(placed.stops).toBe(1);

    // Straight line first, then it should settle on real roads.
    await expect(page.locator('#r-badge')).toHaveText('real roads', { timeout: 30000 });
    await expect(page.locator('#c-km')).not.toHaveText('— km');
    await expect(page.locator('#c-time')).not.toHaveText('—');
  });

  test('the ops planner gets to "real roads" too', async ({ page }) => {
    // The map code lives twice and has drifted before, so the second copy is
    // driven live as well. ops keeps its state in top-level `let` bindings,
    // which are not window properties - a bare name in a global-scope eval
    // is the only way in.
    test.setTimeout(90000);
    await page.goto('/ops/');
    await page.fill('#em', EMAIL);
    await page.fill('#pw', PASSWORD);
    await page.click('text=Sign in');
    await expect(page.locator('#app')).toBeVisible({ timeout: 20000 });

    await page.waitForFunction(() => {
      try { return (0, eval)('typeof addStop === "function" && Array.isArray(RUN)'); }
      catch (e) { return false; }
    }, null, { timeout: 20000 });

    const stops = await page.evaluate(() => (0, eval)(`
      BOARD = [{ site_id: 90001, name: 'Routing check', place: 'Bindura',
                 lat: -17.3, lng: 31.3333, avg_litres: 20000 }];
      RUN = [];
      addStop(90001);
      RUN.length;
    `));
    expect(stops).toBe(1);

    await expect(page.locator('#r-badge')).toHaveText('real roads', { timeout: 30000 });
    await expect(page.locator('#c-km')).not.toHaveText('— km');
    await expect(page.locator('#c-time')).not.toHaveText('—');
  });
});
