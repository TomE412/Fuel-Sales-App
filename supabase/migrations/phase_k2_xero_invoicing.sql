-- phase_k2_xero_invoicing.sql
--
-- Step 2 of the Xero API work: everything the Send button needs.
--   * where a customer's Xero contact is remembered,
--   * which account code each product posts to,
--   * the proof on a sale that it has already been invoiced.
--
-- Run this BEFORE deploying xero-lookup / xero-send or pushing the app file.

-- ============================================================
-- PART 1 - look first, change nothing
-- ============================================================

select 'sales already carrying a Xero invoice id' as check,
       coalesce((select count(*)::text from information_schema.columns
                  where table_name = 'sales' and column_name = 'xero_invoice_id'),
                '0') as column_exists;

-- ============================================================
-- PART 2 - the customer's Xero contact
-- ============================================================

alter table customer_locations add column if not exists xero_contact_id   text;
alter table customer_locations add column if not exists xero_contact_name text;
alter table customer_locations add column if not exists xero_matched_at   timestamptz;
alter table customer_locations add column if not exists xero_matched_by   text;

comment on column customer_locations.xero_contact_id is
  'Xero''s own ContactID. Set once, by hand, from the matching screen. The '
  'app never creates a Xero contact: without this a sale refuses to send, '
  'because handing Xero an unknown NAME makes it invent a second contact '
  'and split the customer''s statement.';

-- Two customers must never share one Xero contact - that would merge their
-- invoices. ZWG customers in particular are kept apart on purpose.
create unique index if not exists customer_locations_xero_contact_key
  on customer_locations (xero_contact_id)
  where xero_contact_id is not null;

-- ============================================================
-- PART 3 - which account each product posts to
-- ============================================================

create table if not exists xero_product_accounts (
  fuel_type     text primary key,
  account_code  text not null,
  account_name  text,
  tax_type      text not null default 'NONE',
  tax_name      text,
  updated_at    timestamptz not null default now(),
  updated_by    text
);

comment on table xero_product_accounts is
  'Tom''s chart of accounts is split per product, so one account code will '
  'not do. Seeded 17 Dec 2026 from his own invoices; the Xero setup screen '
  'overwrites these from the live chart of accounts, so a renamed account '
  'is fixed by re-picking rather than by editing a file.';

insert into xero_product_accounts (fuel_type, account_code, account_name, tax_type, tax_name)
values
  ('Diesel',   '200-001', 'Sales - Diesel (USD)',   'NONE', 'Tax Exempt (0%)'),
  ('Petrol',   '200-002', 'Sales - Petrol (USD)',   'NONE', 'Tax Exempt (0%)'),
  ('Paraffin', '200-003', 'Sales - Paraffin (USD)', 'NONE', 'Tax Exempt (0%)')
on conflict (fuel_type) do nothing;

alter table xero_product_accounts enable row level security;

drop policy if exists xero_product_accounts_read on xero_product_accounts;
create policy xero_product_accounts_read on xero_product_accounts
  for select to authenticated using (true);

drop policy if exists xero_product_accounts_write on xero_product_accounts;
create policy xero_product_accounts_write on xero_product_accounts
  for all to authenticated
  using      (current_user_role() in ('accounts','admin'))
  with check (current_user_role() in ('accounts','admin'));

-- ============================================================
-- PART 4 - the proof a sale has been invoiced
-- ============================================================

-- Xero's own InvoiceID (a long id, not the INV-0388 number). This is the
-- permanent duplicate guard: a sale carrying one is never sent again, and
-- a correction UPDATES that invoice instead of creating a second.
alter table sales add column if not exists xero_invoice_id text;
alter table sales add column if not exists xero_sent_at    timestamptz;
alter table sales add column if not exists xero_sent_by    text;

comment on column sales.xero_invoice_id is
  'Xero''s InvoiceID for this sale. Its presence - not the invoice number - '
  'is what proves the sale was invoiced through the API.';

create unique index if not exists sales_xero_invoice_id_key
  on sales (xero_invoice_id)
  where xero_invoice_id is not null;

-- ============================================================
-- CHECK - all five must come back true
-- ============================================================

select
  (select count(*) from information_schema.columns
     where table_name = 'customer_locations'
       and column_name in ('xero_contact_id','xero_contact_name','xero_matched_at','xero_matched_by')) = 4
    as customer_columns_added,
  (select count(*) from xero_product_accounts) >= 3
    as three_products_seeded,
  (select count(*) from information_schema.columns
     where table_name = 'sales'
       and column_name in ('xero_invoice_id','xero_sent_at','xero_sent_by')) = 3
    as sales_columns_added,
  (select count(*) from pg_indexes
     where indexname = 'sales_xero_invoice_id_key') = 1
    as invoice_id_is_unique,
  (select count(*) from pg_indexes
     where indexname = 'customer_locations_xero_contact_key') = 1
    as contact_id_is_unique;
