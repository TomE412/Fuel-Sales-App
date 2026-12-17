// xero-callback
//
// Xero sends the browser here after you approve the connection. It swaps the
// one-time code for tokens, stores them, and sends you back to the tracker.
//
// Verify JWT: OFF - and it HAS to be. Xero redirects a plain browser here and
// cannot carry a Supabase login. What protects it instead:
//   * the ticket in `state` exists only if a signed-in accounts/admin user
//     started the connection through xero-connect,
//   * it is deleted the moment it is used, so a replay finds nothing,
//   * it expires after 10 minutes,
//   * without a valid ticket this function does nothing at all.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL  = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY   = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
                   ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const CLIENT_ID     = Deno.env.get("XERO_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("XERO_CLIENT_SECRET") ?? "";
const REDIRECT_URI  = Deno.env.get("XERO_REDIRECT_URI")
                   ?? `${SUPABASE_URL}/functions/v1/xero-callback`;
const BACK_TO       = Deno.env.get("XERO_RETURN_URL")
                   ?? "https://tome412.github.io/Fuel-Sales-App/accounts/";

const TICKET_MINUTES = 10;

function home(result: string, why?: string) {
  const u = new URL(BACK_TO);
  u.searchParams.set("xero", result);
  if (why) u.searchParams.set("why", why.slice(0, 200));
  return new Response(null, { status: 302, headers: { Location: u.toString() } });
}

Deno.serve(async (req) => {
  const url   = new URL(req.url);
  const code  = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  // Xero itself refused, or the user pressed Cancel.
  const refused = url.searchParams.get("error");
  if (refused) return home("cancelled", refused);

  if (!code || !state) return home("error", "Xero did not send a code back.");
  if (!CLIENT_ID || !CLIENT_SECRET) {
    return home("error", "XERO_CLIENT_ID or XERO_CLIENT_SECRET is missing from the Edge Function secrets.");
  }

  const admin = createClient(SUPABASE_URL, SERVICE_KEY);

  // --- the ticket, used once -----------------------------------------
  const { data: ticket } = await admin
    .from("xero_oauth_state")
    .select("state, created_at, created_by")
    .eq("state", state)
    .maybeSingle();

  if (!ticket) return home("error", "That connection link was already used, or did not come from the tracker.");

  await admin.from("xero_oauth_state").delete().eq("state", state);

  const ageMin = (Date.now() - new Date(ticket.created_at).getTime()) / 60000;
  if (ageMin > TICKET_MINUTES) {
    return home("error", "The connection took longer than " + TICKET_MINUTES + " minutes. Please press Connect again.");
  }

  // --- code for tokens -------------------------------------------------
  const basic = btoa(`${CLIENT_ID}:${CLIENT_SECRET}`);
  const tokenRes = await fetch("https://identity.xero.com/connect/token", {
    method: "POST",
    headers: {
      "Authorization": "Basic " + basic,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
    }),
  });

  const tokenText = await tokenRes.text();
  if (!tokenRes.ok) {
    await admin.from("xero_connection").update({ last_error: tokenText.slice(0, 500) }).eq("id", 1);
    return home("error", "Xero refused the sign-in. " + tokenText.slice(0, 120));
  }

  const tokens = JSON.parse(tokenText);

  // --- which organisation did they pick? -------------------------------
  const connRes = await fetch("https://api.xero.com/connections", {
    headers: {
      "Authorization": "Bearer " + tokens.access_token,
      "Content-Type": "application/json",
    },
  });

  if (!connRes.ok) {
    return home("error", "Signed in, but could not read which organisation was chosen.");
  }

  const orgs = await connRes.json();
  if (!Array.isArray(orgs) || orgs.length === 0) {
    return home("error", "No Xero organisation was granted. Press Connect again and tick the organisation.");
  }

  // Xero's practice organisation is ALWAYS named "Demo Company (<region>)".
  // Taking orgs[0] blindly connected the app to the demo company, because
  // that is simply what Xero listed first - and nothing on screen said so.
  // A real organisation always wins; the demo is used only if it is the
  // only one granted.
  const isDemo = (o: any) =>
    String(o?.tenantName ?? "").trim().toLowerCase().startsWith("demo company");

  const real = orgs.filter((o: any) => !isDemo(o));
  const org  = real.length ? real[0] : orgs[0];

  // If two REAL organisations were granted we cannot guess which is wanted.
  // Say so plainly rather than pick one silently: the wrong organisation
  // means invoices landing in another company's books.
  const realNames = real.map((o: any) => o.tenantName).join(", ");

  const note = real.length > 1
    ? real.length + " organisations were granted (" + realNames + "). Using "
      + org.tenantName + ". Disconnect the others in Xero if that is wrong."
    : (orgs.length > 1
        ? "Xero's demo company was also granted and has been ignored. Using "
          + org.tenantName + "."
        : null);

  const { error: saveErr } = await admin.from("xero_connection").update({
    tenant_id:         org.tenantId,
    tenant_name:       org.tenantName ?? null,
    refresh_token:     tokens.refresh_token,
    access_token:      tokens.access_token,
    access_expires_at: new Date(Date.now() + (Number(tokens.expires_in) || 1800) * 1000).toISOString(),
    connected_at:      new Date().toISOString(),
    connected_by:      ticket.created_by,
    last_error:        note,
  }).eq("id", 1);

  if (saveErr) return home("error", "Connected to Xero but could not save it: " + saveErr.message);

  return home("connected");
});
