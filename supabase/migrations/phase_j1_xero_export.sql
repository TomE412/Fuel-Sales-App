-- phase_j1_xero_export.sql
--
-- Lets the Accounts team send delivered sales into Xero without re-typing
-- them. There is NO Xero API involved: the app writes Xero's own
-- SalesInvoiceTemplate.csv, which Xero imports under
-- Business > Invoices > Import.
--
-- That matters, because the API route needs a paid Xero developer plan
-- ($25 AUD/month for the Client Credentials app type) and a client secret
-- that could never live in this repo - GitHub Pages serves every file
-- publicly. The CSV route costs nothing and needs no secret.
--
-- Decisions taken 15 Dec 2026:
--   * InvoiceNumber = the delivery note number, so Xero and the paperwork
--     carry the same reference.
--   * One invoice per load (one sale = one invoice = one delivery note).
--   * USD only, so the CSV's Currency column is left blank and Xero uses
--     the organisation default.
--
-- Run this BEFORE pushing accounts/index.html.

-- ============================================================
-- PART 1 - the delivery note, and an export trail
-- ============================================================

alter table sales add column if not exists delivery_note_no   text;
alter table sales add column if not exists xero_exported_at   timestamptz;
alter table sales add column if not exists xero_exported_by   text;

comment on column sales.delivery_note_no is
  'Typed by Accounts before export. Becomes InvoiceNumber in the Xero CSV, '
  'so it must be unique - see the index below.';
comment on column sales.xero_exported_at is
  'Set when the sale was written into a Xero CSV. Null means never exported.';

-- One delivery note must not become two invoice numbers in Xero. Partial,
-- so the 3,500 existing rows (all null) are unaffected and a sale without
-- a note yet is still perfectly legal.
create unique index if not exists sales_delivery_note_no_key
  on sales (delivery_note_no)
  where delivery_note_no is not null;

-- The export reads "delivered, not cancelled, not yet exported", so give
-- it an index rather than a 3,500-row scan every time.
create index if not exists sales_xero_pending_idx
  on sales (xero_exported_at, delivered_at)
  where xero_exported_at is null;

-- ============================================================
-- PART 2 - the two codes Xero demands on every line
-- ============================================================
-- AccountCode and TaxType are required by the template and are the same
-- on every fuel line, so they are settings, not per-sale data.
--
-- Deliberately NOT added to app_settings: widening that table's update
-- policy to let Accounts fix a wrong tax code would also let them write
-- ors_key and road_factor. Its own table keeps the blast radius small.

create table if not exists xero_settings (
  id          integer primary key default 1,
  account_code text,
  tax_type     text,
  updated_at   timestamptz not null default now(),
  updated_by   text,
  constraint xero_settings_single_row check (id = 1)
);

insert into xero_settings (id) values (1) on conflict (id) do nothing;

comment on table xero_settings is
  'The AccountCode and TaxType written onto every line of the Xero sales '
  'invoice CSV. Read them off Xero: Accounting > Chart of accounts for the '
  'code, and Accounting > Advanced > Tax rates for the tax type.';

alter table xero_settings enable row level security;

-- Everyone signed in may read them: the export screen shows what it will
-- write, and a rep seeing a nominal code is not a disclosure.
drop policy if exists xero_settings_read on xero_settings;
create policy xero_settings_read on xero_settings
  for select to authenticated
  using (true);

-- Only the people who actually invoice may change them.
drop policy if exists xero_settings_update on xero_settings;
create policy xero_settings_update on xero_settings
  for update to authenticated
  using (current_user_role() in ('accounts','admin'))
  with check (current_user_role() in ('accounts','admin'));

-- No insert and no delete policy on purpose: the single row is created
-- here and must never be removed or duplicated.

-- ============================================================
-- CHECK - run this and read the three lines it returns
-- ============================================================

select 'new sales columns (expect 3)' as check,
       count(*)::text as result
  from information_schema.columns
 where table_name = 'sales'
   and column_name in ('delivery_note_no','xero_exported_at','xero_exported_by')
union all
select 'xero_settings row (expect 1)',
       count(*)::text from xero_settings
union all
select 'xero_settings policies (expect 2)',
       count(*)::text from pg_policies
 where tablename = 'xero_settings';
