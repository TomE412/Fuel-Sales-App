// xero-connect
//
// Starts the Xero sign-in. The Accounts tracker calls this; it answers with
// the address to send the browser to. It creates NOTHING in Xero.
//
// Verify JWT: ON. Only a signed-in accounts or admin user may begin a
// connection, and that is what makes the open xero-callback safe: no ticket
// exists unless someone who is allowed to started it.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY     = Deno.env.get("SUPABASE_ANON_KEY")
                  ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
                  ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const CLIENT_ID    = Deno.env.get("XERO_CLIENT_ID") ?? "";
const REDIRECT_URI = Deno.env.get("XERO_REDIRECT_URI")
                  ?? `${SUPABASE_URL}/functions/v1/xero-callback`;

// Least privilege, and granular on purpose.
//
// "accounting.transactions" is the scope every example on the internet
// still shows. Xero DEPRECATED it and refuses it outright for apps created
// on or after 2 March 2026, which is why the first attempt came back
// invalid_scope. accounting.invoices is its replacement for our purposes,
// and it is tighter: the old one also carried bank transactions, payments
// and manual journals, none of which this app has any business touching.
const SCOPES = [
  "openid", "profile", "email",
  "accounting.invoices",        // create the sales invoice
  "accounting.contacts.read",   // match customers - read only, never create
  "accounting.settings.read",   // the chart of accounts and tax rates
  "offline_access",             // stay connected without signing in daily
].join(" ");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function say(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  if (!CLIENT_ID) {
    return say({ error: "XERO_CLIENT_ID is not set in this project's Edge Function secrets." }, 500);
  }

  // --- who is asking -------------------------------------------------
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader) return say({ error: "Not signed in." }, 401);

  const asUser = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userErr } = await asUser.auth.getUser();
  if (userErr || !userData?.user) return say({ error: "Not signed in." }, 401);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY);

  const { data: profile } = await admin
    .from("profiles")
    .select("role, full_name")
    .eq("id", userData.user.id)
    .maybeSingle();

  const role = profile?.role ?? "";
  if (role !== "accounts" && role !== "admin") {
    return say({ error: "Only Accounts or an administrator can connect Xero." }, 403);
  }

  // --- mint a single-use ticket --------------------------------------
  const state = crypto.randomUUID() + "." + crypto.randomUUID();

  // Tidy anything abandoned. Keeps the table from growing on failed attempts.
  await admin.from("xero_oauth_state")
    .delete()
    .lt("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());

  const { error: stateErr } = await admin.from("xero_oauth_state").insert({
    state,
    created_by: profile?.full_name ?? userData.user.email ?? "unknown",
  });

  if (stateErr) return say({ error: "Could not start the connection: " + stateErr.message }, 500);

  // --- where to send the browser -------------------------------------
  const url = "https://login.xero.com/identity/connect/authorize"
    + "?response_type=code"
    + "&client_id="    + encodeURIComponent(CLIENT_ID)
    + "&redirect_uri=" + encodeURIComponent(REDIRECT_URI)
    + "&scope="        + encodeURIComponent(SCOPES)
    + "&state="        + encodeURIComponent(state);

  return say({ url });
});
