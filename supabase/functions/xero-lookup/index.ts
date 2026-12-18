// xero-lookup
//
// Reads reference lists OUT of Xero: contacts, accounts, tax rates. It never
// writes anything to Xero. The Xero setup screen uses it so you pick from
// your real chart of accounts and your real contacts instead of typing codes.
//
// Verify JWT: ON.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL  = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY      = Deno.env.get("SUPABASE_ANON_KEY")
                   ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SERVICE_KEY   = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
                   ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const CLIENT_ID     = Deno.env.get("XERO_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("XERO_CLIENT_SECRET") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function say(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------
// The pass. Xero access tokens last 30 minutes; the refresh token lasts 60
// days AND IS REPLACED EVERY TIME IT IS USED. Failing to store the new one
// breaks the connection, so the save happens before anything else is done.
//
// (This helper is repeated in xero-send on purpose: each function is pasted
// into Supabase as a single file, so they cannot share a module.)
// ---------------------------------------------------------------------
async function xeroPass(admin: any) {
  const { data: c } = await admin
    .from("xero_connection").select("*").eq("id", 1).maybeSingle();

  if (!c || !c.refresh_token) {
    throw new Error("Xero is not connected. Open Export to Xero and press Connect to Xero.");
  }

  const goodFor60More = c.access_token && c.access_expires_at
    && new Date(c.access_expires_at).getTime() > Date.now() + 60_000;

  if (goodFor60More) return { token: c.access_token, tenant: c.tenant_id };

  const res = await fetch("https://identity.xero.com/connect/token", {
    method: "POST",
    headers: {
      "Authorization": "Basic " + btoa(`${CLIENT_ID}:${CLIENT_SECRET}`),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: c.refresh_token,
    }),
  });

  const text = await res.text();
  if (!res.ok) {
    await admin.from("xero_connection")
      .update({ last_error: "Could not renew the Xero pass: " + text.slice(0, 300) })
      .eq("id", 1);
    throw new Error(
      "Xero would not renew the connection. If nobody has invoiced for over "
      + "60 days this is expected - press Connect to Xero again.");
  }

  const t = JSON.parse(text);

  await admin.from("xero_connection").update({
    access_token:      t.access_token,
    refresh_token:     t.refresh_token ?? c.refresh_token,
    access_expires_at: new Date(Date.now() + (Number(t.expires_in) || 1800) * 1000).toISOString(),
    last_error:        null,
  }).eq("id", 1);

  return { token: t.access_token, tenant: c.tenant_id };
}

async function xeroGet(path: string, pass: { token: string; tenant: string }) {
  const res = await fetch("https://api.xero.com/api.xro/2.0/" + path, {
    headers: {
      "Authorization": "Bearer " + pass.token,
      "Xero-tenant-id": pass.tenant,
      "Accept": "application/json",
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error("Xero said: " + text.slice(0, 200));
  return JSON.parse(text);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader) return say({ error: "Not signed in." }, 401);

  const asUser = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData } = await asUser.auth.getUser();
  if (!userData?.user) return say({ error: "Not signed in." }, 401);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY);
  const { data: profile } = await admin
    .from("profiles").select("role").eq("id", userData.user.id).maybeSingle();

  if (!["accounts", "admin"].includes(profile?.role ?? "")) {
    return say({ error: "Only Accounts or an administrator can read the Xero lists." }, 403);
  }

  let what = "contacts";
  try { what = (await req.json())?.what ?? "contacts"; } catch (_) { /* default */ }

  try {
    const pass = await xeroPass(admin);

    if (what === "accounts") {
      const j = await xeroGet('Accounts?where=Class=="REVENUE"', pass);
      return say({
        accounts: (j.Accounts ?? []).map((a: any) => ({
          code: a.Code, name: a.Name, taxType: a.TaxType, status: a.Status,
        })).filter((a: any) => a.code),
      });
    }

    if (what === "taxrates") {
      const j = await xeroGet("TaxRates", pass);
      return say({
        taxRates: (j.TaxRates ?? []).map((t: any) => ({
          type: t.TaxType, name: t.Name, rate: t.EffectiveRate, status: t.Status,
        })),
      });
    }

    // The Products & Services list. An invoice line that carries an ItemCode
    // is filed by Xero against that product, which is what stops the
    // accountant re-coding every line by hand. SalesDetails is included
    // because the item already knows its own account and tax - handy for
    // checking ours agree with Xero's.
    if (what === "items") {
      const j = await xeroGet("Items", pass);
      return say({
        items: (j.Items ?? []).map((i: any) => ({
          code:        i.Code,
          name:        i.Name ?? null,
          description: i.Description ?? i.SalesDetails?.Description ?? null,
          isSold:      i.IsSold !== false,
          accountCode: i.SalesDetails?.AccountCode ?? null,
          taxType:     i.SalesDetails?.TaxType ?? null,
        })).filter((i: any) => i.code),
      });
    }

    // Contacts, every page. summaryOnly keeps the payload small - all we
    // need is the id and the name.
    const out: any[] = [];
    for (let page = 1; page <= 25; page++) {
      const j = await xeroGet(
        `Contacts?summaryOnly=true&includeArchived=false&page=${page}`, pass);
      const batch = j.Contacts ?? [];
      for (const c of batch) {
        out.push({ id: c.ContactID, name: c.Name, status: c.ContactStatus });
      }
      if (batch.length < 100) break;
    }
    return say({ contacts: out, count: out.length });

  } catch (e) {
    return say({ error: (e as Error).message }, 400);
  }
});
