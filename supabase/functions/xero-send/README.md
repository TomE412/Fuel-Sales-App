# Invoicing from the tracker — step 2 of the Xero work

Written for: Tom, doing this once, in order.

This adds two more programs on Supabase and the two buttons that use them:
**Customer matching** and **Send to Xero**.

After this, pressing Send creates **draft** invoices in Xero and writes Xero's
own invoice number back onto each sale. Nothing reaches a customer until you
approve the drafts in Xero.

---

## Before you start

**The Xero connection has to be live.** As of writing it is not — the tracker
still says *Not connected*. Press **Connect to Xero** first, because the
matching screen reads your contact list out of Xero and cannot work without
it.

---

## Step 1 — Run the SQL

Supabase: **SQL Editor** → paste → **Run**.
`supabase/migrations/phase_k2_xero_invoicing.sql`

It adds three things:

| What | Why |
|---|---|
| A Xero contact against each customer | So an invoice is filed against the right contact instead of a name Xero has to guess at. |
| A product-to-account table | Your chart of accounts is split per product, so one code will not do. Seeded with 200-001 / 200-002 / 200-003. |
| `xero_invoice_id` on each sale | The permanent proof it was invoiced. A sale carrying one is never sent again. |

The last query returns five columns. **All five must say true.**

Two unique indexes are part of this and are not optional: one stops the same
Xero invoice being claimed by two sales, the other stops two customers
sharing one Xero contact — which would merge their statements.

---

## Step 2 — Deploy the two functions

Same as last time: **Edge Functions** → **Deploy a new function** → **Via
Editor**, name it exactly, paste the file, **Deploy**.

| Name it exactly | Paste this file | Verify JWT |
|---|---|---|
| `xero-lookup` | `supabase/functions/xero-lookup/index.ts` | **ON** |
| `xero-send` | `supabase/functions/xero-send/index.ts` | **ON** |

Both stay **ON**. Only `xero-callback` is off, and that has not changed.

No new secrets. These use the same `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET`
you added already.

---

## Step 3 — Push the app file

`accounts/index.html`. Admin does not get this yet.

---

## Step 4 — Match the customers, once

Open **Export to Xero** → **Customer matching**.

It lists your customers against your real Xero contacts. Customers with an
invoice waiting are shown first and marked **waiting** — those are the only
ones that matter today; the rest can be done when they next order.

Most will match exactly by name, so there is a button that does those in one
go: **Accept all N**. Read the number before you press it, then work down
whatever is left by picking from the dropdown.

**The app will never create a Xero contact.** If a customer genuinely is not
in Xero yet, add them in Xero and press Done, then reopen the screen. A
contact created by mistake splits that customer's statement in two, and
nobody notices until the month-end chase.

---

## Step 5 — Send one invoice

Do not start with forty.

1. Open **Export to Xero**. The green button now says **Send N to Xero**.
2. Before pressing it, check the number is what you expect.
3. Press it, confirm, and wait.
4. Open Xero and look at the draft: the customer, the litres, the price, the
   account it posted to, and the Reference — which carries the delivery note,
   exactly as the CSV does today.

If it is right, the tracker will show Xero's invoice number against that sale
and the padlock will be closed.

---

## What the screen tells you afterwards

Anything held back is grouped by reason, with the sale numbers listed. The
reasons are the same six the tracker already uses, plus two new ones:

| Reason | What to do |
|---|---|
| this customer is not matched to a Xero contact yet | Press **Match those customers now** |
| no Xero account is set for *(product)* | A sale with a blank product. Set it on the tracker. |
| sent earlier but Xero never answered | **Check Xero before resending.** See below. |

---

## The one case that needs your judgement

If the connection drops at the wrong moment, Xero may have created the
invoice while we never heard back. The tracker marks that sale and **refuses
to send it again on its own**, because a blind retry is exactly how a
customer gets invoiced twice.

Look in Xero for a draft with that delivery note in the Reference field.

- **It is there** → the invoice exists. Tell me and I will attach it to the
  sale, or leave it and raise nothing further.
- **It is not there** → nothing was created, and the sale can be sent again.

Within six minutes this cannot happen at all: Xero recognises the repeat and
hands back the first invoice instead of making a second.

---

## What is still not built

- Admin has none of this yet. It goes in once this is proven in one place.
- The account codes are seeded from what you gave me rather than picked from
  a live list. The picker is a small job and the codes are right, so it is
  not urgent.
- The app's own invoice counter is still there. It is switched off once you
  are happy, and the CSV stays as the fallback.
