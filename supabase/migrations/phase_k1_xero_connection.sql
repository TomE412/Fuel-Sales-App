-- phase_k1_xero_connection.sql
--
-- Step 1 of the Xero API work: the CONNECTION only. After this and the two
-- Edge Functions, the Accounts tracker can say "Xero connected". Nothing can
-- create an invoice yet, because nothing that creates one has been built.
--
-- Why a table at all: Xero hands back a refresh token that has to survive
-- between visits, and it CANNOT live in the apps - every file on GitHub
-- Pages is public. So it lives here, in a table no app can read, and only
-- the Edge Function (service role) ever touches it.
--
-- Decisions taken 17 Dec 2026:
--   * Draft invoices. Tom confirmed a Xero draft already carries its number.
--   * USD only. ZWG stays manual in Xero - his call, 17 Dec 2026.
--   * Accounts are per product: 200-001 Diesel, 200-002 Petrol,
--     200-003 Paraffin, all Tax Exempt (0%). The mapping table for those
--     comes in a later step, read live from Xero rather than typed.
--
-- Run this BEFORE deploying the functions or pushing accounts/index.html.

-- ============================================================
-- PART 1 - look first, change nothing
-- ============================================================

select 'xero_connection exists already?' as check,
       coalesce((select 'YES - this has been run before'
                   from information_schema.tables
                  where table_name = 'xero_connection'), 'no - first run') as result;

-- ============================================================
-- PART 2 - the connection itself
-- ============================================================

create table if not exists xero_connection (
  id                 integer primary key default 1,
  tenant_id          text,
  tenant_name        text,
  refresh_token      text,
  access_token       text,
  access_expires_at  timestamptz,
  connected_at       timestamptz,
  connected_by       text,
  last_error         text,
  constraint xero_connection_single_row check (id = 1)
);

insert into xero_connection (id) values (1) on conflict (id) do nothing;

comment on table xero_connection is
  'The live Xero link. refresh_token and access_token are credentials: no '
  'app may read this table, and no RLS policy is written for it on purpose. '
  'Only the xero-connect / xero-callback Edge Functions touch it, through '
  'the service role, which bypasses RLS. Read xero_connection_status '
  'instead for anything shown on screen.';

alter table xero_connection enable row level security;

-- DELIBERATELY NO POLICIES.
-- With RLS on and no policy, every signed-in user is refused, which is what
-- we want: the tokens are not the app's business. This mirrors the way
-- push_subscriptions is closed even to admins.

-- ============================================================
-- PART 3 - what the screen is allowed to see
-- ============================================================

-- Safe columns only - never the tokens. The view runs as its owner, so it
-- can read the table above; the WHERE clause is what stops a rep seeing it.
create or replace view xero_connection_status as
select
  tenant_name,
  connected_at,
  connected_by,
  last_error,
  access_expires_at,
  (refresh_token is not null) as connected
from xero_connection
where current_user_role() in ('accounts','admin');

comment on view xero_connection_status is
  'What the Accounts tracker shows about the Xero link. Carries no token. '
  'Returns no rows at all unless the reader is accounts or admin.';

grant select on xero_connection_status to authenticated;

-- ============================================================
-- PART 4 - the one-time handshake ticket
-- ============================================================

-- Xero sends the browser back to xero-callback, which cannot require a
-- login (Xero does not carry one). This table is what stops a stranger
-- calling that address: a row is created only by a signed-in accounts or
-- admin user starting the connection, it is used once, and it expires.
create table if not exists xero_oauth_state (
  state       text primary key,
  created_at  timestamptz not null default now(),
  created_by  text
);

comment on table xero_oauth_state is
  'Single-use tickets for the Xero sign-in handshake. Rows live minutes. '
  'Closed to the apps for the same reason as xero_connection.';

alter table xero_oauth_state enable row level security;
-- No policies here either, and for the same reason.

-- ============================================================
-- CHECK - all four must come back true
-- ============================================================

select
  (select count(*) from xero_connection) = 1
    as one_connection_row,
  (select count(*) from pg_policies
     where tablename = 'xero_connection') = 0
    as connection_has_no_policies,
  (select count(*) from pg_policies
     where tablename = 'xero_oauth_state') = 0
    as state_has_no_policies,
  (select count(*) from information_schema.views
     where table_name = 'xero_connection_status') = 1
    as status_view_exists;
