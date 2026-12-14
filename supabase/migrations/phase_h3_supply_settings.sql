-- =====================================================================
-- PHASE H3 - THE SUPPLY SWITCH
--
-- One row, one flag: is supply publishing a cost to the reps or not?
--
-- WHY THIS EXISTS. Publishing a cost of the day only works while somebody
-- is actually there to publish it. If Niel goes on leave and nobody picks
-- it up, the reps would be left with a cost that gets older every day. So
-- he can switch publishing OFF before he goes, and every rep app falls
-- straight back to how it worked before this feature: an empty cost box
-- they type themselves.
--
-- The flag does NOT touch history. A cost is copied onto each sale when it
-- is saved, so every sale already logged keeps the figure it was saved
-- with, whether this is on or off, now or later.
--
-- Re-runnable. Safe to paste twice.
-- =====================================================================


-- ===========================================================
-- PART 1 - CHECK WHAT IS ALREADY THERE.
-- ===========================================================
select 'fuel_costs table' as item,
       case when to_regclass('public.fuel_costs') is null
            then 'MISSING - run phase_h1_fuel_costs.sql first'
            else 'exists' end as state
union all
select 'current_user_role() helper',
       case when to_regprocedure('public.current_user_role()') is null
            then 'MISSING - the write policy below needs it' else 'exists' end
union all
select 'supply_settings table',
       case when to_regclass('public.supply_settings') is null
            then 'not yet - will be created below' else 'already exists' end;


-- ===========================================================
-- PART 2 - BUILD.
-- ===========================================================
create table if not exists supply_settings (
  -- Exactly one row, forever. Same shape as alert_settings, so there is
  -- never a "no settings yet" case for an app to handle.
  id            smallint primary key default 1 check (id = 1),

  -- false = reps type their own cost, as the app worked before phase H1.
  publishing    boolean not null default true,

  updated_at    timestamptz not null default now(),
  updated_by    text
);

insert into supply_settings (id) values (1) on conflict (id) do nothing;


-- --- who can see and change it ------------------------------------------
-- Every signed-in person reads it: a rep's phone has to know whether a
-- published cost applies. Only administrators change it, which is the
-- same gate as the Supply page itself.
alter table supply_settings enable row level security;

drop policy if exists supply_settings_read on supply_settings;
create policy supply_settings_read on supply_settings
  for select to authenticated using (true);

drop policy if exists supply_settings_write on supply_settings;
create policy supply_settings_write on supply_settings for update to authenticated
  using      (current_user_role() = 'admin')
  with check (current_user_role() = 'admin');

-- Deliberately no insert and no delete policy. There is one row and it is
-- created above; nobody needs to add or remove one.


-- ===========================================================
-- PART 3 - CHECK IT WORKED.
-- Expect exactly one row, publishing = true.
-- ===========================================================
select id, publishing, updated_at, coalesce(updated_by, '(never changed)') as updated_by
from supply_settings;
