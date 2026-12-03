-- phase_f3_cancel_on_boards.sql
--
-- Lets an order be cancelled from the delivery boards: the TV dashboard,
-- the ops planner and the admin Overview.
--
-- RUN THIS BEFORE PUSHING THE APP FILES.
--
-- The apps ask for these two columns inside their main sales SELECT, so
-- until they exist PostgREST rejects the whole read with
--   column sales.cancelled_at does not exist
-- and the boards fall back to their localStorage cache - a wall display
-- frozen on the last good copy, with the sync clock stopped. Nothing is
-- lost, but nothing new arrives either.
--
-- ---------------------------------------------------------------------
-- WHY NEW COLUMNS AT ALL
--
-- Cancelling itself needs none: status='cancelled' already existed, and
-- every board, view and report on this database already skips it.
--
-- These two exist for the "Cancelled - last 7 days" strip, which is what
-- makes a wrong cancellation recoverable and tells ops who stood a load
-- down. The strip is bounded on cancelled_at and NOT on updated_at,
-- because updated_at moves on any later edit and a long-dead order would
-- climb back onto the strip the moment anything else about it changed.
--
-- Same shape as the undelivered_at / undelivered_by pair added in
-- phase_d4_undo_delivered.sql, for the same reason.
--
-- NO POLICY CHANGES ARE NEEDED. Cancelling is an UPDATE on sales, and the
-- live policies already cover every role that can reach these boards:
--   ops_admin_update_sales   using (current_user_role() in ('ops','admin'))
--   accounts_update_sales    using (current_user_role() = 'accounts')
--   rep_update_own_sales     using (auth.uid() = rep_id)
-- Releasing the truck is a DELETE on delivery_assignment, already covered
-- by da_write ("for all" to ops, accounts and admin).
--
-- An order cancelled BEFORE this migration carries no stamp and so never
-- appears on the strip. That is deliberate: it is old news, and the strip
-- exists to catch mistakes made in the last few days. No backfill.
-- ---------------------------------------------------------------------

alter table sales add column if not exists cancelled_at timestamptz;
alter table sales add column if not exists cancelled_by text;

-- Partial, because the strip only ever reads the rows that have a stamp,
-- and on a healthy month that is a handful out of a thousand.
create index if not exists sales_cancelled_at_idx
  on sales (cancelled_at)
  where cancelled_at is not null;


-- ---------------------------------------------------------------------
-- CHECK. Both columns must report 1, and the index 1.
-- ---------------------------------------------------------------------
select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'sales'
      and column_name = 'cancelled_at')               as has_cancelled_at,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'sales'
      and column_name = 'cancelled_by')               as has_cancelled_by,
  (select count(*) from pg_indexes
    where schemaname = 'public' and tablename = 'sales'
      and indexname = 'sales_cancelled_at_idx')       as has_index;
