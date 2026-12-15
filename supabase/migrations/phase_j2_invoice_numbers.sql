-- ===========================================================================
-- PHASE J2 - invoice numbers on sales
--
-- Phase J1 put the delivery note on a sale and sent it to Xero as the
-- Reference. This adds the invoice number itself, so the export can continue
-- the sequence Xero is already running instead of leaving the column blank.
--
-- Why the unique index matters more here than it did for the delivery note:
-- Xero refuses an invoice number it has used before, and it keeps refusing it
-- even after the invoice is deleted. A number handed over twice is therefore
-- not a mistake that can be tidied up - it burns that number for good. The
-- index below makes the app catch it in the tracker, where it is one box to
-- fix, rather than in Xero, where it is a failed import.
--
-- Re-runnable. Run this BEFORE pushing accounts/index.html and admin/index.html.
-- ===========================================================================

alter table sales add column if not exists invoice_no text;

-- Partial, so the thousands of sales with no invoice number yet are not all
-- fighting over a single NULL. Postgres treats NULLs as distinct anyway, but
-- the partial index also keeps it small.
create unique index if not exists sales_invoice_no_key
  on sales (invoice_no)
  where invoice_no is not null;

-- Lets the export window say "the last one this app issued was INV-1040"
-- without scanning every sale ever logged.
alter table xero_settings add column if not exists last_invoice_no text;

-- ---------------------------------------------------------------------------
-- CHECK - all three rows must come back true
-- ---------------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'invoice_no') = 1
    as sales_has_invoice_no,
  (select count(*) from pg_indexes
     where tablename = 'sales' and indexname = 'sales_invoice_no_key') = 1
    as unique_index_exists,
  (select count(*) from information_schema.columns
     where table_name = 'xero_settings' and column_name = 'last_invoice_no') = 1
    as settings_has_last_number;
