-- phase_f4_cleanup_dead_objects.sql
--
-- Housekeeping, 10 December 2026. Three unrelated small things, each
-- independent of the others:
--
--   1. routes.standard_km          ADD    — never ran, and the admin
--                                           Settings rate-sheet importer
--                                           writes to it, so that importer
--                                           fails today.
--   2. rep_payments                DROP   — table exists, zero rows, no app
--                                           code refers to it at all.
--   3. sales.invoice_ref           DROP   — column exists, four rows carry a
--                                           delivery-note number, no app code
--                                           reads or writes it.
--
-- RUN PART 1 FIRST and read the result. Parts 2-4 are each safe to re-run,
-- but 3 and 4 DESTROY DATA and cannot be undone. The Supabase SQL editor
-- shows only the last statement's output, which is why they are separated.


-- ===========================================================
-- PART 1 — LOOK ONLY. Changes nothing.
-- ===========================================================

select 'routes.standard_km exists?' as question,
       case when exists (select 1 from information_schema.columns
                         where table_schema='public' and table_name='routes'
                           and column_name='standard_km')
            then 'yes - part 2 will do nothing' else 'no - part 2 will add it' end as answer
union all
select 'rep_payments row count (expect 0)',
       coalesce((select count(*)::text from rep_payments), '(no such table)')
union all
select 'sales rows carrying an invoice_ref',
       (select count(*)::text from sales where invoice_ref is not null)
union all
select 'those invoice_ref values (about to be lost)',
       coalesce((select string_agg(customer || ' = ' || invoice_ref, ' | ')
                 from sales where invoice_ref is not null), '(none)');


-- ===========================================================
-- PART 2 — ADD routes.standard_km. Safe, adds nothing but an empty column.
-- ===========================================================
-- This is phase_a5_routes_standard_km.sql, which was written but never run.
-- The Settings rate-sheet importer upserts this column, so until it exists
-- that import fails outright.

alter table routes add column if not exists standard_km numeric;


-- ===========================================================
-- PART 3 — DROP rep_payments. IRREVERSIBLE.
-- ===========================================================
-- Confirmed on 10 Dec 2026: the table exists, holds zero rows, and the
-- string "rep_payments" appears nowhere in any app file. Part 1 prints the
-- row count — if it is not 0, STOP and do not run this.

drop table if exists rep_payments;


-- ===========================================================
-- PART 4 — DROP sales.invoice_ref. IRREVERSIBLE, AND IT HAS DATA IN IT.
-- ===========================================================
-- Four sales carry a delivery-note number here (Part 1 prints them). No app
-- code reads or writes the column, so nothing on screen changes — but those
-- four reference numbers are gone for good. Tom asked for it to go anyway on
-- 10 Dec 2026, having been shown the values.

alter table sales drop column if exists invoice_ref;


-- ===========================================================
-- PART 5 — CHECK. Expect exactly: standard_km present, the other two gone.
-- ===========================================================

select 'routes.standard_km' as object,
       case when exists (select 1 from information_schema.columns
                         where table_schema='public' and table_name='routes'
                           and column_name='standard_km')
            then 'PRESENT - correct' else 'MISSING - part 2 did not run' end as state
union all
select 'rep_payments table',
       case when exists (select 1 from information_schema.tables
                         where table_schema='public' and table_name='rep_payments')
            then 'STILL THERE - part 3 did not run' else 'gone - correct' end
union all
select 'sales.invoice_ref',
       case when exists (select 1 from information_schema.columns
                         where table_schema='public' and table_name='sales'
                           and column_name='invoice_ref')
            then 'STILL THERE - part 4 did not run' else 'gone - correct' end
order by object;
