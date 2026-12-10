-- phase_f5_fix_assignment_backfill.sql
--
-- Fixes the backfill in phase_f2_incremental_sync.sql, which cannot work as
-- written.
--
-- THE BUG. phase_f2 Part 1 creates this:
--
--     create trigger assignment_set_updated_at
--       before update on delivery_assignment
--       for each row execute function public.touch_assignment_updated_at();
--
-- ...whose whole job is `new.updated_at = now()`. Part 2 then tries to give
-- each row an honest history:
--
--     update delivery_assignment
--     set updated_at = coalesce(en_route_at, seen_by_rep_at, assigned_at)
--     ...
--
-- That UPDATE fires the trigger, which throws the value away and writes
-- now() instead. Every row ends up stamped with the moment the migration
-- ran — which is exactly the failure phase_f2's own Part 3 check warns
-- about: "If oldest and newest are both today the backfill did not take."
-- It was never going to take.
--
-- HOW BAD IS IT? Not very, and not urgent. The screens poll for rows with
-- updated_at newer than their last sync. With every row stamped "now", the
-- first poll after the migration correctly returns nothing, so the boards
-- look right. What is lost is the honest history: anything that reasons
-- about WHEN an assignment last changed is reading the migration date
-- rather than the truth, and a restore-from-backup or a re-run cannot
-- rebuild it. Worth fixing, not worth a panic.
--
-- SAFE TO RE-RUN: it rebuilds updated_at from the row's own columns, so
-- running it twice gives the same answer.


-- ===========================================================
-- PART 1 — LOOK ONLY. Changes nothing.
-- ===========================================================
-- If "distinct dates" is 1 and it is today, the backfill never took.

select 'rows in delivery_assignment' as question, count(*)::text as answer
  from delivery_assignment
union all
select 'distinct updated_at dates', count(distinct updated_at::date)::text
  from delivery_assignment
union all
select 'oldest updated_at', coalesce(min(updated_at)::date::text, '(none)')
  from delivery_assignment
union all
select 'newest updated_at', coalesce(max(updated_at)::date::text, '(none)')
  from delivery_assignment
union all
select 'rows that have a real history to restore',
       count(*)::text from delivery_assignment
  where coalesce(en_route_at, seen_by_rep_at, assigned_at) is not null;


-- ===========================================================
-- PART 2 — THE BACKFILL, with the trigger held off.
-- ===========================================================
-- disable trigger / enable trigger is the whole fix: it stops the trigger
-- overwriting the values this statement is trying to write. The trigger is
-- switched back on in the same transaction, so it cannot be left off even
-- if the update fails.

begin;

alter table delivery_assignment disable trigger assignment_set_updated_at;

-- No "recently touched" guard this time. phase_f2's version had
--   where updated_at >= now() - interval '5 minutes'
-- to spare rows it had already done, but after the failed run EVERY row
-- looks recently touched, so that guard now excludes nothing and protects
-- nothing. Rebuilding straight from the row's own columns is both simpler
-- and genuinely re-runnable.
update delivery_assignment
   set updated_at = coalesce(en_route_at, seen_by_rep_at, assigned_at)
 where coalesce(en_route_at, seen_by_rep_at, assigned_at) is not null;

alter table delivery_assignment enable trigger assignment_set_updated_at;

commit;


-- ===========================================================
-- PART 3 — CHECK.
-- ===========================================================
-- Expect the trigger back on, and a SPREAD of dates: more than one distinct
-- date, with the oldest earlier than today. If everything is still today,
-- either there is genuinely no history in those columns (see Part 1's last
-- row) or Part 2 did not run.

select 'trigger is back on' as check,
       case when exists (
         select 1 from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
         where c.relname = 'delivery_assignment'
           and t.tgname = 'assignment_set_updated_at'
           and t.tgenabled <> 'D')
       then 'yes - correct' else 'NO - RE-ENABLE IT BEFORE LEAVING' end as result
union all
select 'distinct updated_at dates', count(distinct updated_at::date)::text
  from delivery_assignment
union all
select 'oldest updated_at', coalesce(min(updated_at)::date::text, '(none)')
  from delivery_assignment
union all
select 'newest updated_at', coalesce(max(updated_at)::date::text, '(none)')
  from delivery_assignment;
