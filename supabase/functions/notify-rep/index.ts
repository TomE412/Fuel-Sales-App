// notify-rep — sends phone notifications about a load.
//
// TWO DIRECTIONS OF TRAFFIC, and the name of this function only describes
// the first one:
//
//   OUTWARD, to a rep   — stages "assigned", "en_route", "delivered".
//                         Called by the TV dashboard and the admin Overview
//                         board after the office books a truck, sends a load
//                         on its way, or marks it delivered.
//   INWARD, to the office — stage "new_order". Called by the rep app the
//                         moment a rep logs an order, so Munya and Molly are
//                         told while it is still worth planning around
//                         rather than finding it on the board an hour later.
//
// Also called with stage "test" by either app, so somebody can prove
// notifications reach their own phone before it matters.
//
// The name is now half right. It stayed as "notify-rep" on purpose: the URL
// is wired into four apps and a rename would mean redeploying all of them to
// fix something only a developer ever reads.
//
// WHY THIS EXISTS AT ALL: the private key that signs a push message cannot
// live in the apps. They are static pages on GitHub Pages and anything in
// them is public. So the signing happens here, where the key is a secret.
//
// WHAT IT IS NOT: this is not where any in-app marker comes from. The rep's
// bell is worked out in the rep app from three timestamps, and the ops
// planner's NEW pill is worked out from created_at. Both need nothing from
// here. This is only the buzz on a shut phone. If this function is broken,
// or never deployed at all, every app keeps working and everyone still sees
// everything the next time they look. That is on purpose.

import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

// Supabase renamed its keys: the old anon / service_role pair became
// publishable / secret on newer projects. Which pair a project gets depends on
// when it was made, so both names are accepted and a missing one is reported
// by name rather than crashing with "undefined".
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ANON_KEY     = Deno.env.get("SUPABASE_ANON_KEY")
                  ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
                  ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
const VAPID_PUBLIC  = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:marketing@skelsee.co.zw";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

type Stage = "assigned" | "en_route" | "delivered" | "new_order" | "test";

const STAGES: Record<Stage, { title: string }> = {
  assigned:  { title: "Truck assigned" },
  en_route:  { title: "On its way" },
  delivered: { title: "Delivered" },
  new_order: { title: "New order" },
  test:      { title: "Notifications are on" },
};

// Which app a phone signed up from. 'ops' hears about orders coming in,
// everything else hears about its own loads going out. See
// phase_g1_ops_order_alerts.sql.
type App = "ops" | "sales";

const litres = (n: number | null) =>
  n == null ? "" : n.toLocaleString("en-GB") + " L";

// A date column arrives as the plain text "2026-12-12". Splitting the string
// is deliberate: building a Date from it and formatting that would drag UTC
// into a question that has no timezone in it, and Harare is UTC+2, so a
// delivery set for the 12th would announce itself as the 11th.
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const dayMonth = (ymd: string | null) => {
  if (!ymd) return "";
  const [y, m, d] = String(ymd).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return "";
  return d + " " + MON[m - 1];
};

// Who reaches the ops planner. Mirrors PeopleApp._defaultApps in the admin
// app: an explicit tick list wins, and no list at all means the role decides.
// An empty list means deliberately nothing, which is NOT the same as unset -
// that distinction is the whole reason the column is nullable.
const DEFAULT_APPS: Record<string, string[]> = {
  rep:      ["admin", "sales"],
  ops:      ["admin", "dashboard", "ops", "sales"],
  accounts: ["accounts", "admin", "sales"],
  admin:    ["accounts", "admin", "dashboard", "ops", "sales"],
};
const appsFor = (p: { role?: string | null; app_access?: string[] | null }) =>
  p.app_access === null || p.app_access === undefined
    ? (DEFAULT_APPS[p.role ?? ""] ?? [])
    : p.app_access;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  // Everything this needs, checked by name up front. A function that falls
  // over on an undefined key three steps later is a support call; a function
  // that names the missing setting is a thirty second fix.
  const missing = [
    !SUPABASE_URL  && "SUPABASE_URL",
    !ANON_KEY      && "SUPABASE_ANON_KEY (or SUPABASE_PUBLISHABLE_KEY)",
    !SERVICE_KEY   && "SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY)",
    !VAPID_PUBLIC  && "VAPID_PUBLIC_KEY",
    !VAPID_PRIVATE && "VAPID_PRIVATE_KEY",
  ].filter(Boolean);
  if (missing.length) {
    return json({ error: "Missing from Edge Functions -> Secrets: " + missing.join(", "),
                  hint: "The SUPABASE_* ones are normally provided automatically. " +
                        "If one of those is named here, add it by hand from " +
                        "Project Settings -> API." }, 500);
  }

  // ---- who is asking -------------------------------------------------
  // The caller's own token, checked with the ANON key so row-level security
  // still applies to them. A missing or junk token gets nothing.
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "not signed in" }, 401);

  const asCaller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: who, error: whoErr } = await asCaller.auth.getUser();
  if (whoErr || !who?.user) return json({ error: "not signed in" }, 401);
  const callerId = who.user.id;

  let body: { sale_id?: number | string; stage?: Stage; app?: App };
  try { body = await req.json(); } catch { return json({ error: "bad request body" }, 400); }

  const stage = body.stage as Stage;
  if (!stage || !(stage in STAGES)) {
    return json({ error: "stage must be one of " + Object.keys(STAGES).join(", ") }, 400);
  }

  // The service-role client bypasses row-level security, which is the only
  // way to read a DIFFERENT person's subscription while somebody else is the
  // one asking. Everything below it is therefore gated by hand.
  const admin = createClient(SUPABASE_URL, SERVICE_KEY);

  // ---- who is being told, and what -------------------------------------
  let targetUsers: string[];
  let title: string;
  let bodyText: string;
  let tag: string;
  let openUrl: string;
  // Which of a person's phones should hear this. A phone that signed up in
  // the ops planner must not buzz about one rep's delivery, and a rep's own
  // phone must not buzz about every order in the country.
  let wantApp: App;

  if (stage === "test") {
    // Somebody testing their own phone. No role needed - it can only ever
    // reach the person who asked for it. Which app asked decides which of
    // their phones is being tested, so a "test" tapped in the planner does
    // not quietly prove the rep app instead.
    wantApp = body.app === "ops" ? "ops" : "sales";
    targetUsers = [callerId];
    title = STAGES.test.title;
    bodyText = wantApp === "ops"
      ? "This is a test. Your phone will buzz like this when a rep logs a " +
        "new order."
      : "This is a test. Your phone will buzz like this when the office " +
        "books a truck for one of your loads, sends it on its way, or " +
        "marks it delivered.";
    tag = "skelsee-test";
    openUrl = wantApp === "ops" ? "/Fuel-Sales-App/ops/" : "/Fuel-Sales-App/";

  } else if (stage === "new_order") {
    // ---- inward: a rep has just logged an order, tell the office --------
    if (body.sale_id == null) return json({ error: "sale_id is required" }, 400);

    const { data: sale, error: saleErr } = await admin.from("sales")
      .select("id, rep_id, rep_name, customer, location, litres, fuel_type, " +
              "delivery_date, status, back_entered")
      .eq("id", Number(body.sale_id)).single();
    if (saleErr || !sale) return json({ error: "no such sale" }, 404);

    // You may announce your own order. The office may announce anybody's,
    // because it already has every other power over a load.
    let allowed = sale.rep_id === callerId;
    if (!allowed) {
      const { data: prof } = await asCaller.from("profiles")
        .select("role").eq("id", callerId).single();
      allowed = !!prof && ["ops", "accounts", "admin"].includes(prof.role);
    }
    if (!allowed) {
      return json({ error: "you can only announce your own order" }, 403);
    }

    // Two kinds of row are not news and must not wake anybody:
    //   - back-entered history, which accounts record after the fact. The
    //     load has already run; there is nothing left to plan.
    //   - a cancelled order, which can arrive here if the rep logs one and
    //     it is pulled before this call lands.
    if (sale.back_entered === true) {
      return json({ sent: 0, skipped: "back-entered history, not a new order" });
    }
    if (sale.status === "cancelled") {
      return json({ sent: 0, skipped: "that order is cancelled" });
    }

    // Everyone who can open the ops planner, except whoever just logged it.
    // Read in full rather than filtered in the query, because the rule has
    // two halves - a tick list OR a role default - and doing that as one
    // PostgREST filter is far harder to read than doing it here.
    const { data: people, error: pplErr } = await admin.from("profiles")
      .select("id, role, app_access, active");
    if (pplErr) return json({ error: "could not read profiles: " + pplErr.message }, 500);

    targetUsers = (people ?? [])
      .filter(p => p.active !== false)
      .filter(p => p.id !== callerId)        // nobody buzzes themselves
      .filter(p => appsFor(p).includes("ops"))
      .map(p => p.id);

    if (!targetUsers.length) {
      return json({ sent: 0, skipped: "nobody else can open the ops planner" });
    }

    title = STAGES.new_order.title;
    const where = [sale.customer, sale.location].filter(Boolean).join(", ");
    const what = [litres(sale.litres), sale.fuel_type].filter(Boolean).join(" ");
    const whenBy = [
      sale.rep_name,
      sale.delivery_date ? "deliver " + dayMonth(sale.delivery_date) : "",
    ].filter(Boolean).join(" · ");
    bodyText = [where, what].filter(Boolean).join("  ·  ")
             + (whenBy ? "\n" + whenBy : "");

    // One tag per ORDER, so each order is its own notification and none can
    // replace another. Tom chose this over a running count on 10 Dec 2026,
    // having been shown that it means 13-26 buzzes on a working day.
    //
    // If that does turn out to be too much, the change is this one line: a
    // single shared tag (say "skelsee-orders") makes each new order REPLACE
    // the last one on the lock screen instead of stacking beside it, which
    // is one buzz per batch. Nothing else needs touching.
    tag = "skelsee-order-" + sale.id;
    openUrl = "/Fuel-Sales-App/ops/";
    wantApp = "ops";

  } else {
    // ---- outward: tell the rep what happened to their load -------------
    // Only the office may tell somebody else about a load.
    const { data: prof } = await asCaller.from("profiles")
      .select("role").eq("id", callerId).single();
    if (!prof || !["ops", "accounts", "admin"].includes(prof.role)) {
      return json({ error: "only ops, accounts or admin can notify a rep" }, 403);
    }
    if (body.sale_id == null) return json({ error: "sale_id is required" }, 400);

    const { data: sale, error: saleErr } = await admin.from("sales")
      .select("id, rep_id, customer, litres")
      .eq("id", Number(body.sale_id)).single();
    if (saleErr || !sale) return json({ error: "no such sale" }, 404);
    if (!sale.rep_id) {
      // Back-entered history has no rep on it. Nothing to tell anyone, and
      // that is not a failure.
      return json({ sent: 0, skipped: "this sale has no rep on it" });
    }

    // Nobody gets buzzed for something they just did themselves. Tom sells
    // as well as administering, so he marks his own loads delivered from the
    // Sales screen - and a phone that buzzes a second after you tapped the
    // button teaches people to ignore it.
    if (sale.rep_id === callerId) {
      return json({ sent: 0, skipped: "that is your own load - no point telling you" });
    }
    targetUsers = [sale.rep_id];

    // The truck and driver, when there is one, because "your load has left"
    // is far less useful than "your load has left on AEZ 9005, ring Chitsa".
    let rig = "";
    if (stage === "assigned" || stage === "en_route") {
      const { data: a } = await admin.from("delivery_assignment")
        .select("vehicle_id, driver_id").eq("sale_id", sale.id).maybeSingle();
      if (a) {
        const [{ data: v }, { data: d }] = await Promise.all([
          a.vehicle_id ? admin.from("vehicles").select("fleet_no, reg_no").eq("id", a.vehicle_id).maybeSingle()
                       : Promise.resolve({ data: null }),
          a.driver_id  ? admin.from("drivers").select("full_name, phone").eq("id", a.driver_id).maybeSingle()
                       : Promise.resolve({ data: null }),
        ]);
        const bits = [
          v ? [v.reg_no, v.fleet_no ? "(" + v.fleet_no + ")" : ""].filter(Boolean).join(" ") : "",
          d ? [d.full_name, d.phone].filter(Boolean).join(" ") : "",
        ].filter(Boolean);
        if (bits.length) rig = "  —  " + bits.join(" · ");
      }
    }

    title = STAGES[stage].title;
    bodyText = [sale.customer, litres(sale.litres)].filter(Boolean).join("  ·  ") + rig;
    // One tag per sale, so three updates on the same load replace each other
    // on the lock screen instead of stacking up three deep.
    tag = "skelsee-sale-" + sale.id;
    openUrl = "/Fuel-Sales-App/";
    wantApp = "sales";
  }

  // ---- send ------------------------------------------------------------
  let subQuery = admin.from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("user_id", targetUsers)
    .is("expired_at", null);

  if (wantApp === "ops") {
    // Only phones that deliberately signed up in the planner.
    subQuery = subQuery.eq("app", "ops");
  } else {
    // Anything that is NOT the planner, which has to include the rows that
    // predate the app column. `.neq('app','ops')` would drop those, because
    // in SQL `null <> 'ops'` is null rather than true - and a rep whose
    // phone quietly stopped buzzing is the one fault nobody reports.
    subQuery = subQuery.or("app.is.null,app.neq.ops");
  }

  const { data: subs, error: subErr } = await subQuery;
  if (subErr) return json({ error: "could not read subscriptions: " + subErr.message }, 500);
  if (!subs?.length) {
    return json({ sent: 0, skipped: wantApp === "ops"
      ? "nobody has turned on notifications in the ops planner yet"
      : "that person has no phone signed up" });
  }

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

  const payload = JSON.stringify({
    title, body: bodyText, tag,
    stage,
    sale_id: body.sale_id ?? null,
    url: openUrl,
  });

  const results = await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 60 * 60 * 12 },   // a day-old delivery update is not worth waking anyone for
      );
      await admin.from("push_subscriptions")
        .update({ last_sent_at: new Date().toISOString(), last_error: null })
        .eq("id", s.id);
      return { id: s.id, ok: true };
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      const msg = (e as Error).message ?? String(e);
      // 404 / 410 mean the app was deleted or the browser rotated the
      // subscription. Stamped rather than deleted, so "I get nothing any
      // more" has something to look at.
      const dead = status === 404 || status === 410;
      await admin.from("push_subscriptions").update({
        last_error: (status ? status + ": " : "") + msg.slice(0, 300),
        ...(dead ? { expired_at: new Date().toISOString() } : {}),
      }).eq("id", s.id);
      return { id: s.id, ok: false, status, error: msg.slice(0, 300), expired: dead };
    }
  }));

  const sent = results.filter(r => r.ok).length;
  return json({
    sent,
    failed: results.length - sent,
    // How many people, not just how many phones - "sent: 3" reads like three
    // people were told when it can equally be one person with three devices.
    people: targetUsers.length,
    // Returned so a test button can say WHY nothing arrived instead of just
    // failing quietly.
    details: results.filter(r => !r.ok),
  });
});
