// Put a stubbed /dashboard/ page into the state it is in when it is really
// polling: signed in, board showing, not locked.
//
// Needed since 15 Dec 2026. Every poller on the dashboard now begins with
// `if (!boardIsLive()) return;`, so that a screen sitting on the login or
// the PIN lock stops pulling live sales every 30 seconds. A test that drives
// fetchData() directly without this returns immediately and quietly asserts
// against an empty board - which is exactly how it failed when the guard
// shipped. Call this straight after stubbing sb, before the first poll.
const MAKE_DASHBOARD_LIVE = `
  DASH_USER = DASH_USER || { id: '00000000-0000-0000-0000-000000000000' };
  document.getElementById('dash-wrap').classList.add('active');
  const __ls = document.getElementById('lock-screen');
  if (__ls) __ls.classList.remove('active');
  if (typeof boardIsLive === 'function' && !boardIsLive()) {
    throw new Error('test harness failed to make the board live');
  }
`;

module.exports = { MAKE_DASHBOARD_LIVE };
