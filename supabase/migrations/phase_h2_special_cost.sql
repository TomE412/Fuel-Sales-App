-- Phase H2 — a special cost price, granted verbally
--
-- WHY THIS EXISTS
-- phase_h1 put one published cost per fuel per day on every sale. That is
-- right nearly always, but supply sometimes grants a better price on a
-- particular load over the phone. Without somewhere to put it the rep has
-- two bad choices: record the generic cost and show a margin that is wrong,
-- or type over it and leave no trace of why.
--
-- So the rep may tick a box and type the price they were given, and the sale
-- carries cost_special = true. That flag is the whole point: without it a
-- negotiated cost reads back as though supply had published it, and the
-- gross profit figures look ordinary when they are not.
--
-- There is deliberately NO column for who granted it. Only one person grants
-- pricing, so a name box on the rep's form would be a box that always says
-- the same thing. The special is granted by message or word of mouth and
-- does not have to be recorded anywhere else; the flag on the sale and the
-- star in the Accounts tracker are the whole of it.
--
-- HOW TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- Safe to re-run. Existing sales are untouched: they get false and null,
-- which is exactly what they were.

alter table sales add column if not exists cost_special boolean not null default false;

-- A special cost has to have a cost. Flagging a load as specially priced
-- while leaving the cost blank would show as "negotiated" in the reports
-- with nothing behind it.
alter table sales drop constraint if exists sales_special_needs_cost;
alter table sales add constraint sales_special_needs_cost
  check (cost_special = false or cost_price is not null);

-- ---------------------------------------------------------------- CHECK
-- Expect: both columns present, the constraint present, and every existing
-- sale sitting at false / null — nothing rewritten.
select 'cost_special column' as check,
       count(*)::text as result
  from information_schema.columns
 where table_schema = 'public' and table_name = 'sales' and column_name = 'cost_special'
union all
select 'constraint sales_special_needs_cost',
       count(*)::text
  from pg_constraint
 where conrelid = 'public.sales'::regclass and conname = 'sales_special_needs_cost'
union all
select 'sales marked special so far (expect 0 on first run)',
       count(*)::text
  from sales where cost_special
union all
select 'sales left untouched',
       count(*)::text
  from sales where cost_special = false;
