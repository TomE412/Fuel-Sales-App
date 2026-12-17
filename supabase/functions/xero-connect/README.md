# Connecting the tracker to Xero — step 1 of the Xero work

Written for: Tom, doing this once, in order.

This folder and `../xero-callback/` hold two small programs that run **on
Supabase**, not in any of the apps. Between them they do one job: let the
Accounts tracker say **"Connected to Skelsee Trading"**.

**Nothing here creates an invoice.** That is deliberate. Invoicing is built
in a later step, once the connection is proven and the product-to-account
mapping is in. If you stop after this page, the only change anyone sees is a
line inside the Export to Xero window telling them whether a link exists. The
CSV download carries on working exactly as it does today, untouched.

---

## Why two programs instead of one

Supabase lets you demand a login per function, and these two need opposite
answers.

| | Who calls it | Login required |
|---|---|---|
| `xero-connect` | the tracker, when you press Connect | **Yes** |
| `xero-callback` | **Xero**, sending your browser back | **No — it cannot be** |

Xero redirects a plain browser to the callback and has no way to carry a
Supabase login, so demanding one would break the connection every time.

That does **not** leave it open. `xero-connect` mints a single-use ticket and
only an accounts or admin user can get one. The callback does nothing at all
without a valid ticket, the ticket is destroyed the moment it is used, and it
expires after ten minutes.

---

## Step 1 — Run the SQL

Supabase: **SQL Editor** → paste → **Run**.

`supabase/migrations/phase_k1_xero_connection.sql`

It has a Part 1 that only looks, then the parts that change things. The last
query returns four columns — **all four must say true**.

It creates a table holding the Xero tokens that **no app can read**: RLS is
on and there is deliberately no policy, so every app is refused and only
these two functions reach it. The tracker reads a separate view carrying the
organisation name and nothing else.

**Run this before deploying the functions or pushing the app file.**

---

## Step 2 — Deploy the two functions

For **each** of them:

1. Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**.
2. Name it **exactly** as below. A different name means nothing happens.
3. Delete the example code, paste in the whole of that function's `index.ts`.
4. Click **Deploy**.

| Name it exactly | Paste this file |
|---|---|
| `xero-connect` | `supabase/functions/xero-connect/index.ts` |
| `xero-callback` | `supabase/functions/xero-callback/index.ts` |

### Then the setting that actually matters

Open each function's **Details / Settings** and set **Verify JWT**:

| Function | Verify JWT |
|---|---|
| `xero-connect` | **ON** — leave it as it comes |
| `xero-callback` | **OFF** — you must turn this off |

If `xero-callback` is left ON, Xero's redirect is rejected and the connection
fails with an unhelpful error. If you only remember one thing from this page,
remember this table.

**Do not change Verify JWT on `notify-rep` or `manage-users`.** Those stay ON.

---

## Step 3 — Check the secrets

You added these when you registered the app:

| Name | |
|---|---|
| `XERO_CLIENT_ID` | from the app's Configuration page |
| `XERO_CLIENT_SECRET` | the one shown only once |

Neither is written down in this repository, on purpose — every file here is
public on GitHub Pages.

You do **not** need to add `SUPABASE_URL` or the Supabase keys; Supabase puts
those in by itself. Two optional ones exist only if something moves later:
`XERO_REDIRECT_URI` and `XERO_RETURN_URL`. Leave both out and the functions
use the right values.

---

## Step 4 — Push the app file

`accounts/index.html` — drag it into GitHub Desktop as usual.

---

## Step 5 — Press the button

1. Open the Accounts app and sign in.
2. Press **Export to Xero**.
3. At the top of that window there is now a line reading **"Not connected to
   Xero"** with a **Connect to Xero** button.
4. Press it. Xero asks you to sign in and to choose the organisation.
5. Tick **Skelsee**, allow it.
6. You land back on the tracker and it says **Xero is connected**.

The Export to Xero window then shows the organisation name, the date, and who
connected it. Check the organisation name is the right one — that is the
whole point of showing it.

---

## If it does not work

| What you see | What it means |
|---|---|
| "Only Accounts or an administrator can connect Xero" | You are signed in as someone else. |
| "That connection link was already used" | You pressed Back, or opened an old link. Press Connect again. |
| "The connection took longer than 10 minutes" | The ticket expired. Press Connect again. |
| "Xero refused the sign-in" | The client id or secret is wrong, or the redirect URI on the Xero app does not **exactly** match `https://lkaotuavapyvqfuuyzft.supabase.co/functions/v1/xero-callback` |
| A Supabase error page instead of the tracker | `xero-callback` still has Verify JWT ON — step 2. |
| "function not found" | The name is not exactly `xero-connect`. |
| The strip says "Not connected" after a successful connect | The SQL in step 1 was not run, so the view it reads does not exist. |

---

## What is deliberately not here yet

- Anything that creates an invoice.
- The product-to-account mapping (`200-001` Diesel, `200-002` Petrol,
  `200-003` Paraffin). Those will be **read live from Xero and picked from a
  list**, not typed into a file, so a renamed account is fixed by re-picking.
- Refreshing the token when it expires. Nothing calls Xero yet, so nothing
  has needed it. It arrives with the first thing that does.
