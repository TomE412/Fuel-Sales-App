-- PHASE J4 - accounts correcting a sale's figures after the fact
--
-- Litres, price and cost become editable in the Accounts tracker, because the
-- figure a rep logged is an ORDER and the figure that gets invoiced is what
-- the truck actually delivered. A customer who could only take 8,000 of a
-- 10,000 litre order has to be invoiced for 8,000.
--
-- Changing litres or price changes the value of the sale, and the rep's
-- commission with it, so a change is never silent. Three columns record it:
--   edited_at  - when it was last changed
--   edited_by  - who changed it
--   edit_log   - one line per change, newest first, written by the app:
--                "16/12/2026 14:05 Tom Eager - Litres 10,000 -> 8,000"
-- The tracker shows a small icon on an edited row; tapping it reads the log.
-- Nothing is deleted, so the first figure is always still readable.

alter table sales add column if not exists edited_at timestamptz;
alter table sales add column if not exists edited_by text;
alter table sales add column if not exists edit_log  text;

-- CHECK - all three must come back true
select
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'edited_at') = 1 as has_edited_at,
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'edited_by') = 1 as has_edited_by,
  (select count(*) from information_schema.columns
     where table_name = 'sales' and column_name = 'edit_log')  = 1 as has_edit_log;
