-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- ===========================================================================
-- approvals spec rows (docs/approvals/packets/S0.md step 2).
--
-- Unlike the derived rows above, these are SPEC: expected values come from
-- docs/approvals/04-architecture.md §4, 05-security-privacy.md §2 and
-- EXECUTION.md §3 and are literal on purpose. Each row prints
-- expected=[every check name] and actual=[the checks that hold]; PASS iff
-- equal, so a FAIL row names exactly what is missing. Nothing here aborts on
-- a migration that lacks the object under test (the red run prints every row).
-- ===========================================================================

-- The 04 §4 table list — the literal every spec row below iterates over.
\set QUIET on
create temp table spec_tables (name text primary key);
insert into spec_tables values
  ('workspaces'), ('admins'), ('people'), ('ooo_delegates'), ('templates'),
  ('template_versions'), ('requests'), ('request_versions'), ('step_notifications'),
  ('step_actions'), ('action_intents'), ('action_tokens'), ('audit_events'),
  ('clocks'), ('subscriptions');
\set QUIET off

-- SHAPE — every table exists; the D-031/D-041 version columns exist.
with col as (
  select table_name as tbl, column_name as col
  from information_schema.columns
  where table_schema = 'public'
),
checks as (
  select 'table:' || name as name, to_regclass('public.' || name) is not null as ok
  from spec_tables
  union all select 'col:requests.current_version_id',
    exists (select 1 from col where tbl = 'requests' and col = 'current_version_id')
  union all select 'col:request_versions.supersedes_version_id',
    exists (select 1 from col where tbl = 'request_versions' and col = 'supersedes_version_id')
  union all select 'col:audit_events.version_id',
    exists (select 1 from col where tbl = 'audit_events' and col = 'version_id')
  union all select 'col:requests.fx_rate',
    exists (select 1 from col where tbl = 'requests' and col = 'fx_rate')
  union all select 'col:requests.fx_date',
    exists (select 1 from col where tbl = 'requests' and col = 'fx_date')
  union all select 'col:requests.chain_snapshot',
    exists (select 1 from col where tbl = 'requests' and col = 'chain_snapshot')
  union all select 'col:people.manager_person_id',
    exists (select 1 from col where tbl = 'people' and col = 'manager_person_id')
)
select
  'SHAPE' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- RLS_SPEC — every 04 §4 table has RLS on (the derived RLS row above can only
-- compare the migration with itself; this one compares it with the spec).
with checks as (
  select 'rls:' || s.name as name,
         coalesce((select c.relrowsecurity from pg_class c
                   join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relname = s.name), false) as ok
  from spec_tables s
)
select
  'RLS_SPEC' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- STEP_ACTIONS_UNIQUE — a unique index on step_actions over exactly
-- (request_id, version_id, step, person_id), in that order (04 §4, D-041).
with idx as (
  select string_agg(a.attname, ',' order by k.ord) as cols
  from pg_index i
  cross join lateral unnest(i.indkey) with ordinality as k (attnum, ord)
  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
  where i.indrelid = to_regclass('public.step_actions') and i.indisunique
  group by i.indexrelid
),
checks as (
  select 'unique:request_id,version_id,step,person_id' as name,
         exists (select 1 from idx where cols = 'request_id,version_id,step,person_id') as ok
)
select
  'STEP_ACTIONS_UNIQUE' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- SERVICE_ONLY — action_tokens (05 §2: "no client select policy at all") and
-- action_intents: RLS on, zero policies, zero table privileges for the API roles.
with t (name) as (values ('action_tokens'), ('action_intents')),
checks as (
  select t.name || ':rls_on' as name,
         coalesce((select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t.name)), false) as ok
  from t
  union all
  select t.name || ':no_policy',
         to_regclass('public.' || t.name) is not null
         and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.name)
  from t
  union all
  select t.name || ':no_api_grant',
         to_regclass('public.' || t.name) is not null
         and not exists (select 1 from information_schema.role_table_grants g
                         where g.table_schema = 'public' and g.table_name = t.name
                           and g.grantee in ('anon', 'authenticated'))
  from t
)
select
  'SERVICE_ONLY' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;

-- TENANCY_HELPER — auth_workspace_id() exists, is security definer, pins
-- search_path, and every select policy on a tenant table goes through it.
with fn as (
  select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'auth_workspace_id'
),
checks as (
  select 'auth_workspace_id:exists' as name, exists (select 1 from fn) as ok
  union all select 'auth_workspace_id:security_definer', coalesce((select bool_and(prosecdef) from fn), false)
  union all select 'auth_workspace_id:search_path_pinned',
    coalesce((select bool_and(exists (select 1 from unnest(proconfig) c where c like 'search_path=%')) from fn), false)
  union all
  select 'policy_via_helper:' || s.name,
         exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = s.name)
         and not exists (select 1 from pg_policies p
                         where p.schemaname = 'public' and p.tablename = s.name
                           and coalesce(p.qual, '') not like '%auth_workspace_id()%')
  from spec_tables s
  where s.name not in ('action_tokens', 'action_intents')
)
select
  'TENANCY_HELPER' as assertion,
  case when bool_and(ok) then 'PASS' else 'FAIL' end as result,
  'expected=[' || string_agg(name, ',' order by name) || ']' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name) filter (where ok), '') || ']' as actual_list
from checks;
