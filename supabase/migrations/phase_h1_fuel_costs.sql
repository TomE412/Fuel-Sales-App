-- Phase H1 — Supply: the cost price of the day
--
-- WHY THIS EXISTS
-- sales.cost_price has been on the sale form since the start, filled in by
-- hand by whichever rep remembered. As of Sep 2026 one rep completed it on
-- 55-65% of their orders and everybody else managed 0-3%, which is why the
-- margin report refuses to compare reps: the figure measures who fills in a
-- box, not who sells well.
--
-- This table moves the cost off the rep and onto one person in supply, who
-- publishes it once a morning. The apps then stamp that number onto every
-- sale as it is logged.
--
-- IMPORTANT: the cost is COPIED onto the sale at the moment of saving, not
-- looked up later. That is deliberate. It means yesterday's gross profit
-- never changes when today's cost is published, and a sale keeps the cost
-- that was true when it was agreed.
--
-- HOW TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to re-run.

create table if not exists fuel_costs (
  id             bigint generated always as identity primary key,
  cost_date      date   not null,
  fuel_type      text   not null,
  cost_per_litre numeric not null,
  note           text,
  set_by         text,
  set_by_id      uuid,
  set_at         timestamptz not null default now()
);

-- One published cost per fuel per day. Publishing again updates that row
-- rather than adding a second one, so there is never a question of which
-- figure was live.
alter table fuel_costs drop constraint if exists fuel_costs_one_per_day;
alter table fuel_costs add constraint fuel_costs_one_per_day
  unique (cost_date, fuel_type);

-- Same three fuels the sales table allows (see phase_b9).
alter table fuel_costs drop constraint if exists fuel_costs_fuel_type;
alter table fuel_costs add constraint fuel_costs_fuel_type
  check (fuel_type in ('Diesel','Petrol','Paraffin'));

-- A typo of 14.20 instead of 1.420 would quietly turn every sale that day
-- into a catastrophic loss on the reports. This stops it at the door.
alter table fuel_costs drop constraint if exists fuel_costs_sane;
alter table fuel_costs add constraint fuel_costs_sane
  check (cost_per_litre > 0 and cost_per_litre <= 5.00);

alter table fuel_costs enable row level security;

-- Every signed-in person may READ the cost. The reps need it: their app
-- shows the cost and the live margin as they type a price.
drop policy if exists "fuel_costs_read" on fuel_costs;
create policy "fuel_costs_read" on fuel_costs
  for select to authenticated using (true);

-- Only an administrator may PUBLISH one. Niel is set up as an administrator
-- for this purpose. Note this is the role, not the can_manage_users flag,
-- so it does not let him touch anybody's login.
drop policy if exists "fuel_costs_insert" on fuel_costs;
create policy "fuel_costs_insert" on fuel_costs
  for insert to authenticated
  with check (current_user_role() = 'admin');

drop policy if exists "fuel_costs_update" on fuel_costs;
create policy "fuel_costs_update" on fuel_costs
  for update to authenticated
  using (current_user_role() = 'admin');

-- Deliberately NO delete policy. A published cost is a record of what the
-- business was told that day. It can be corrected, not erased.

-- ---------------------------------------------------------------- CHECK
-- Expect: table exists, 3 constraints, 3 policies, 0 rows on first run.
select 'fuel_costs table exists' as check,
       count(*)::text as result
  from information_schema.tables
 where table_schema = 'public' and table_name = 'fuel_costs'
union all
select 'constraints (expect 3)',
       count(*)::text
  from pg_constraint
 where conrelid = 'public.fuel_costs'::regclass
   and conname in ('fuel_costs_one_per_day','fuel_costs_fuel_type','fuel_costs_sane')
union all
select 'policies (expect 3)',
       count(*)::text
  from pg_policies
 where schemaname = 'public' and tablename = 'fuel_costs'
union all
select 'costs published so far',
       count(*)::text
  from fuel_costs;
