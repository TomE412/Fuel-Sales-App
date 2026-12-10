-- phase_g1_ops_order_alerts.sql
--
-- Lets the ops planner receive phone notifications when a rep logs a new
-- order, without those alerts also landing on the rep apps.
--
-- THE PROBLEM THIS SOLVES. push_subscriptions holds one row per PHONE, and
-- until now every row meant the same thing: "this phone wants to hear about
-- loads". Munya and Molly are about to sign their phones up from the OPS
-- PLANNER instead, and they want the opposite traffic - new orders coming
-- in, not deliveries going out.
--
-- A phone that installs both apps gets TWO rows anyway (each app's service
-- worker gets its own subscription from the browser), so the only thing
-- missing is a note saying which app each row came from. That is this
-- column.
--
--   app = 'ops'    -> signed up in the ops planner. Gets new-order alerts.
--   app = 'sales'  -> signed up in the rep app. Gets load alerts.
--   app = null     -> signed up before this column existed. Treated as
--                     'sales', because that is the only app that could
--                     have created it.
--
-- WHY THE SENDER STILL TOLERATES null AFTERWARDS: this migration backfills
-- the existing rows, but a rep running a cached copy of the old app can
-- re-register a phone and write a fresh null row at any time for days
-- afterwards. The Edge Function therefore matches load alerts on "anything
-- that is not 'ops'" rather than on "= 'sales'". If it matched 'sales'
-- exactly, one of those stale re-registrations would silently stop that
-- rep's notifications, which is precisely the failure nobody would report
-- because it looks like a quiet phone.
--
-- SAFE TO RE-RUN. Adds a nullable column and fills in blanks; it cannot
-- destroy anything and running it twice gives the same answer.


-- ===========================================================
-- PART 1 - LOOK ONLY. Changes nothing.
-- ===========================================================

-- No "does the table exist" check in here, deliberately. The counts below
-- name push_subscriptions directly, so if it were missing this whole query
-- would fail to parse and a cheerful "MISSING - run phase_d7 first" row could
-- never print anyway. Confirmed present on the live project, 10 Dec 2026.

select 'the app column' as question,
       case when exists (select 1 from information_schema.columns
                         where table_schema='public'
                           and table_name='push_subscriptions'
                           and column_name='app')
            then 'already there - part 2 will only backfill'
            else 'not there yet - part 2 will add it' end as answer
union all
select 'phones signed up today',
       (select count(*)::text from push_subscriptions)
union all
select 'of those, still live (not expired)',
       (select count(*)::text from push_subscriptions where expired_at is null)
union all
select 'people who could open the ops planner',
       (select count(*)::text from profiles
         where active is not false
           and (
             -- An explicit tick list that includes the planner. app_access is
             -- a text ARRAY, not jsonb, so this is = any(...) - the jsonb
             -- "contains key" operator ? would just error here.
             (app_access is not null and 'ops' = any(app_access))
             -- ...or no list at all, in which case their role decides, and
             -- ops and admin both reach the planner by default.
             or (app_access is null and role in ('ops','admin'))
           ));


-- ===========================================================
-- PART 2 - ADD AND BACKFILL. Safe.
-- ===========================================================

alter table push_subscriptions add column if not exists app text;

-- One string on one line on purpose. Postgres does join two string literals
-- separated by a newline, but that is an easy thing to break when a file is
-- being copied and pasted by hand, and a half-pasted one would error.
comment on column push_subscriptions.app is 'Which app this phone signed up from: ops hears about new orders, sales hears about its own loads. null predates the column and means sales.';

-- Every row that exists before today came from the rep app, because it was
-- the only app with a Turn-on-notifications button.
update push_subscriptions set app = 'sales' where app is null;


-- ===========================================================
-- PART 3 - CHECK.
-- ===========================================================
-- Expect: the column present, and nothing left unlabelled. The 'ops' count
-- is 0 until Munya and Molly tap the button in the planner - that is
-- correct, not a failure.

select 'app column' as item,
       case when exists (select 1 from information_schema.columns
                         where table_schema='public'
                           and table_name='push_subscriptions'
                           and column_name='app')
            then 'PRESENT - correct' else 'MISSING - part 2 did not run' end as state
union all
select 'phones still unlabelled (expect 0)',
       (select count(*)::text from push_subscriptions where app is null)
union all
select 'phones set to hear about loads',
       (select count(*)::text from push_subscriptions where app = 'sales')
union all
select 'phones set to hear about new orders',
       (select count(*)::text from push_subscriptions where app = 'ops')
order by item;
