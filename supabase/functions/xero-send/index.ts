// xero-send
//
// Creates DRAFT sales invoices in Xero from sales on the tracker, and writes
// Xero's own invoice number back onto each sale.
//
// It never sends an invoice number TO Xero - that is the whole point. Xero
// takes the next number from its own sequence and hands it back.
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

// Xero allows 60 calls a minute. One invoice per call, paced, keeps us well
// under it and gives a clean per-sale answer instead of one lump result.
const MAX_PER_RUN = 25;
const PACE_MS     = 1100;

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Same helper as xero-lookup - repeated because each function is pasted into
// Supabase on its own and they cannot share a module. Xero REPLACES the
// refresh token every time it is used, so the new one is stored at once.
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
      grant_type: "refresh_token", refresh_token: c.refresh_token,
    }),
  });

  const text = await res.text();
  if (!res.ok) {
    await admin.from("xero_connection")
      .update({ last_error: "Could not renew the Xero pass: " + text.slice(0, 300) })
      .eq("id", 1);
    throw new Error("Xero would not renew the connection. Press Connect to Xero again.");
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

// The same six checks the tracker shows, done again here. The browser is not
// trusted: it only ever sends a list of sale numbers.
function whyNot(s: any): string | null {
  if (s.xero_invoice_id)                       return "already invoiced in Xero";
  if (s.xero_sent_at)                          return "sent earlier but Xero never answered - check Xero before sending it again";
  if (s.xero_exported_at && !s.xero_unlocked_at) return "already sent to Xero";
  if (s.status !== "delivered")                return "not delivered yet";
  if (s.price_tba)                             return "price still TBA";
  if (!(Number(s.price_per_litre) > 0))        return "no price";
  if (!(Number(s.litres) > 0))                 return "no litres";
  if (!String(s.delivery_note_no ?? "").trim()) return "no delivery note";
  return null;
}

function money(n: any) { return Number(n) || 0; }

// "2026-12-16" -> "16 Dec 2026". Deliberately sliced out of the string rather
// than put through a Date: a plain date parsed as UTC and then printed in
// another timezone slides to the day before, which is exactly how a delivery
// ends up dated a day early on a customer's invoice.
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function prettyDate(ymd: any): string | null {
  const m = String(ymd ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const mon = MONTHS[Number(m[2]) - 1];
  if (!mon) return null;
  return Number(m[3]) + " " + mon + " " + m[1];
}

// Today's date in Harare. Deliberately NOT toISOString(): the Edge Function
// runs on UTC, and Harare is UTC+2, so between 10pm and midnight local that
// would stamp yesterday's date onto a real invoice. en-CA formats YYYY-MM-DD.
function harareToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Harare",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

// Add days to a plain YYYY-MM-DD, in UTC only, so no timezone can shift it.
function addDays(ymd: string, days: number): string {
  const [y, m, d] = String(ymd).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  const p = (n: number) => String(n).padStart(2, "0");
  return t.getUTCFullYear() + "-" + p(t.getUTCMonth() + 1) + "-" + p(t.getUTCDate());
}

// How many days the customer gets. The column is free text and some of it is
// dirty - "7 days days", " days" - so the number is taken wherever it appears
// rather than by matching whole phrases.
//   "COD" -> 0   "14 days" -> 14   "7 days days" -> 7   " days" -> null
function termDays(term: any): number | null {
  const s = String(term ?? "").trim();
  const n = s.match(/\d+/);
  if (n) return Number(n[0]);
  if (/cod/i.test(s)) return 0;
  return null;
}

// Whole days between two plain dates. Only used to rescue a sale whose
// payment_term is unreadable: whatever gap the tracker already worked out is
// a better guess than assuming cash on delivery.
function daysApart(from: any, to: any): number | null {
  if (!from || !to) return null;
  const a = Date.parse(String(from) + "T00:00:00Z");
  const b = Date.parse(String(to)   + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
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
    .from("profiles").select("role, full_name").eq("id", userData.user.id).maybeSingle();

  if (!["accounts", "admin"].includes(profile?.role ?? "")) {
    return say({ error: "Only Accounts or an administrator can send invoices to Xero." }, 403);
  }
  const who = profile?.full_name ?? userData.user.email ?? "Accounts";

  let ids: number[] = [];
  try { ids = (await req.json())?.sale_ids ?? []; } catch (_) { /* none */ }
  ids = ids.map(Number).filter((n) => Number.isFinite(n));
  if (!ids.length) return say({ error: "No sales were chosen." }, 400);

  const tooMany = ids.length > MAX_PER_RUN;
  const batch   = ids.slice(0, MAX_PER_RUN);

  // --- everything is read fresh from the database, never from the browser ---
  const { data: sales, error: readErr } = await admin
    .from("sales")
    .select("id, customer, customer_id, location, fuel_type, litres, price_per_litre, "
          + "price_tba, sale_date, delivery_date, payment_due, payment_term, status, delivery_note_no, "
          + "xero_invoice_id, xero_sent_at, xero_exported_at, xero_unlocked_at")
    .in("id", batch);

  if (readErr) return say({ error: "Could not read the sales: " + readErr.message }, 500);

  const { data: accounts } = await admin.from("xero_product_accounts").select("*");
  const accountFor = (fuel: string) =>
    (accounts ?? []).find((a: any) => a.fuel_type === fuel);

  let pass;
  try { pass = await xeroPass(admin); }
  catch (e) { return say({ error: (e as Error).message }, 400); }

  // Worked out once, so a run that straddles midnight cannot date half the
  // batch today and half of it tomorrow.
  const today = harareToday();

  const results: any[] = [];

  for (const s of (sales ?? [])) {
    const stop = whyNot(s);
    if (stop) { results.push({ id: s.id, ok: false, why: stop }); continue; }

    const acct = accountFor(s.fuel_type ?? "");
    if (!acct) {
      results.push({ id: s.id, ok: false,
        why: `no Xero account is set for ${s.fuel_type || "a blank product"}` });
      continue;
    }

    // The customer must already be matched to a Xero contact. We never send a
    // bare name: Xero would invent a second contact and split the statement.
    let contactId: string | null = null;
    let contactWhy = "this customer is not matched to a Xero contact yet";
    if (s.customer_id) {
      const { data: cust } = await admin
        .from("customer_locations")
        .select("xero_contact_id, invoice_name")
        .eq("id", s.customer_id).maybeSingle();
      if (cust?.xero_contact_id) contactId = cust.xero_contact_id;
    } else {
      contactWhy = "this sale is not linked to a customer record";
    }
    if (!contactId) { results.push({ id: s.id, ok: false, why: contactWhy }); continue; }

    const delivered = prettyDate(s.delivery_date || s.sale_date);

    // Three ways back to the tracker from one invoice line: the Order number
    // (the left-hand column of the tracker), the delivery note in Xero's
    // Reference field, and the delivery date. Tom's call, 18 Dec 2026.
    const desc = [s.fuel_type || "Fuel",
                  money(s.litres).toLocaleString("en-GB") + " litres",
                  s.location || ""].filter(Boolean).join(" \u2014 ")
               + (delivered ? " (delivered " + delivered + ")" : "")
               + " \u2014 Order " + s.id;

    // The invoice is dated the day it is RAISED, not the day the fuel went
    // out, because that is when Xero's books receive it. Tom's decision,
    // 17 Dec 2026.
    const invoiceDate = today;

    // ...and the customer's terms therefore run from that date too, so an
    // invoice is never created already overdue. A COD sale delivered a
    // fortnight ago becomes due today, not a fortnight ago.
    const days = termDays(s.payment_term)
              ?? daysApart(s.delivery_date || s.sale_date, s.payment_due)
              ?? 0;
    const dueDate = addDays(invoiceDate, Math.max(0, days));

    // The line Xero receives. ItemCode is what files it against the product
    // in Xero's Products & Services, which is what stops the accountant
    // re-coding every line by hand.
    const line: any = {
      Description: desc,
      Quantity: money(s.litres),
      UnitAmount: money(s.price_per_litre),
      AccountCode: acct.account_code,
      TaxType: acct.tax_type || "NONE",
    };

    // Left off entirely when blank. An EMPTY item code is not the same as no
    // item code - Xero refuses the whole invoice for one, and a refused
    // invoice is a sale nobody can bill.
    if (acct.item_code) line.ItemCode = String(acct.item_code).trim();

    const payload = {
      Type: "ACCREC",
      Contact: { ContactID: contactId },
      Date: invoiceDate,
      DueDate: dueDate,
      Reference: String(s.delivery_note_no).trim(),
      Status: "DRAFT",
      LineAmountTypes: "Exclusive",
      LineItems: [line],
      // No InvoiceNumber. Xero takes the next one from its own sequence.
    };

    // Written BEFORE the call. If the answer is lost we still know an attempt
    // was made, and whyNot() above refuses to send it blindly a second time.
    await admin.from("sales")
      .update({ xero_sent_at: new Date().toISOString(), xero_sent_by: who })
      .eq("id", s.id);

    try {
      const res = await fetch("https://api.xero.com/api.xro/2.0/Invoices", {
        method: "POST",
        headers: {
          "Authorization":   "Bearer " + pass.token,
          "Xero-tenant-id":  pass.tenant,
          "Content-Type":    "application/json",
          "Accept":          "application/json",
          // Protects a retry within 6 minutes: Xero returns the first answer
          // instead of creating a second invoice.
          "Idempotency-Key": `skelsee-sale-${s.id}-${String(s.delivery_note_no).trim()}`,
        },
        body: JSON.stringify({ Invoices: [payload] }),
      });

      const text = await res.text();

      if (!res.ok) {
        // A refusal means Xero created NOTHING, so the attempt marker is
        // cleared and the sale can simply be fixed and sent again.
        await admin.from("sales")
          .update({ xero_sent_at: null, xero_sent_by: null }).eq("id", s.id);

        let why = text.slice(0, 300);
        try {
          const j = JSON.parse(text);
          const v = j?.Elements?.[0]?.ValidationErrors;
          if (Array.isArray(v) && v.length) why = v.map((e: any) => e.Message).join(" ");
          else if (j?.Message) why = j.Message;
        } catch (_) { /* keep the raw text */ }
        results.push({ id: s.id, ok: false, why: "Xero refused it: " + why });
        await sleep(PACE_MS);
        continue;
      }

      const j   = JSON.parse(text);
      const inv = j?.Invoices?.[0];
      if (!inv?.InvoiceID) {
        results.push({ id: s.id, ok: false,
          why: "Xero answered without an invoice - check Xero before resending." });
        await sleep(PACE_MS);
        continue;
      }

      const stamp = new Date().toISOString();
      const { error: saveErr } = await admin.from("sales").update({
        xero_invoice_id:   inv.InvoiceID,
        invoice_no:        inv.InvoiceNumber ?? null,
        invoiced:          !!inv.InvoiceNumber,
        xero_exported_at:  stamp,          // closes the padlock
        xero_exported_by:  who,
        xero_unlocked_at:  null,
        xero_unlocked_by:  null,
      }).eq("id", s.id);

      results.push({
        id: s.id, ok: true,
        invoiceNumber: inv.InvoiceNumber ?? null,
        invoiceId: inv.InvoiceID,
        savedLocally: !saveErr,
        why: saveErr
          ? "Created in Xero as " + (inv.InvoiceNumber ?? "a draft")
            + " but the tracker could not record it: " + saveErr.message
          : null,
      });

    } catch (e) {
      // A dropped connection. The attempt marker is deliberately LEFT in
      // place: Xero may well have created it, and a blind retry is exactly
      // how a customer gets invoiced twice.
      results.push({ id: s.id, ok: false,
        why: "The connection dropped. Check Xero for this one before sending it again." });
    }

    await sleep(PACE_MS);
  }

  return say({
    sent:      results.filter((r) => r.ok).length,
    refused:   results.filter((r) => !r.ok).length,
    remaining: tooMany ? ids.length - MAX_PER_RUN : 0,
    results,
  });
});
