// Console errors that are already there and are nobody's fault today, kept in
// one place so two specs cannot disagree about what counts as noise.
//
// Each entry is a real fault with a real reason. They are listed so a NEW
// error cannot hide among them — anything not matched here still fails.
const KNOWN_NOISE = [
  // The admin shell asks for a delivery_plan table that was never created.
  // phase_c1_delivery_plan.sql exists in supabase/migrations but has not been
  // run. Fires at sign-in, on every admin page load.
  /delivery_plan/,
  // loadChase() in the admin Overview writes to n-ripe / ripe-list, neither of
  // which exists in admin/index.html. Same root cause as the eight
  // long-standing failures in the full suite. Whether it lands inside a given
  // test's listening window is a matter of timing, which is why it has to be
  // named rather than left to luck.
  /Cannot set properties of null/,
  /n-ripe|ripe-list/,
  // manage-users was deployed on 4 Nov 2026, so its CORS-preflight failures
  // are no longer expected and are no longer tolerated here. If they come
  // back, the function has stopped answering and the tests should say so.
  //
  // The generic companion to all of the above. Deliberately last, and
  // deliberately broad: a bare "failed to load resource" carries no detail to
  // match on, so it can only ever be tolerated wholesale.
  /Failed to load resource/,
];

/** Strips the known noise, leaving only errors worth failing a test over. */
function realErrors(errors) {
  return (errors || []).filter(e => !KNOWN_NOISE.some(rx => rx.test(e)));
}

// Tables the apps ask for that do not exist in the live database. Each one is
// a real gap, named here so a 404 can be tolerated BY TABLE rather than by
// tolerating every 404 in sight — a test that watches responses can then stay
// strict about anything else going missing.
//
//  - delivery_plan: the phase_c1 migration has not been run. Confirmed absent
//    from the live database on 10 Dec 2026. This one is NOT only cosmetic —
//    the admin Logistics > Dash planning board cannot save, so dragging an
//    order onto a truck there raises an error popup. Left deliberately: the
//    board is unused, and the Assign button on the delivery board already
//    does that job properly through delivery_assignment.
//
// weekly_forecast_snapshots WAS listed here and has been removed: it EXISTS
// on the live database and holds 15 rows (measured 10 Dec 2026, answering in
// 437 ms). Leaving it listed was not harmless. The forecast test allows one
// generic "failed to load" console line per 404 against this list, so a
// phantom entry inflated that allowance by one and quietly gave cover to a
// second, real failure. Anything added here must be re-checked against the
// live database, not inherited.
const MISSING_TABLES = ['delivery_plan'];

/** True if this URL is a request against a table known not to exist. */
function isMissingTable404(url) {
  return MISSING_TABLES.some(t => (url || '').includes(t));
}

module.exports = { KNOWN_NOISE, realErrors, MISSING_TABLES, isMissingTable404 };
