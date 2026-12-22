-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- migration-probe assertions
--
-- Expected lists are passed in as psql variables by run.sh, derived from the
-- migration under test (never hardcoded here): :'rls_expected',
-- :'auth_writes_expected', :'functions_expected' — each a comma-separated
-- list of names, sorted.
--
-- Each assertion prints exactly one row: assertion name, PASS|FAIL, the
-- expected list, the actual list (both enumerated in full, per law 5).

with expected_rls as (
  select trim(x) as name
  from unnest(string_to_array(:'rls_expected', ',')) as x
  where trim(x) <> ''
),
actual_rls as (
  select c.relname as name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relrowsecurity = true
),
rls_cmp as (
  select
    coalesce((select string_agg(name, ',' order by name) from expected_rls), '') as expected,
    coalesce((select string_agg(name, ',' order by name) from actual_rls), '') as actual
)
select
  'RLS' as assertion,
  case when expected = actual then 'PASS' else 'FAIL' end as result,
  'expected=[' || expected || ']' as expected_list,
  'actual=[' || actual || ']' as actual_list
from rls_cmp;

with expected_fns as (
  select trim(x) as name
  from unnest(string_to_array(:'functions_expected', ',')) as x
  where trim(x) <> ''
),
actual_pinned as (
  select p.proname as name
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proconfig is not null
    and exists (
      select 1 from unnest(p.proconfig) cfg where cfg like 'search_path=%'
    )
),
sp_cmp as (
  select
    coalesce((select string_agg(name, ',' order by name) from expected_fns), '') as expected,
    coalesce((select string_agg(name, ',' order by name) from actual_pinned), '') as actual
)
select
  'SEARCH_PATH' as assertion,
  case when expected = actual then 'PASS' else 'FAIL' end as result,
  'expected=[' || expected || ']' as expected_list,
  'actual=[' || actual || ']' as actual_list
from sp_cmp;

with expected_writes as (
  select trim(x) as name
  from unnest(string_to_array(:'auth_writes_expected', ',')) as x
  where trim(x) <> ''
),
actual_writes as (
  select distinct g.table_name as name
  from information_schema.role_table_grants g
  where g.table_schema = 'public'
    and g.grantee = 'authenticated'
    and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE')
),
aw_cmp as (
  select
    coalesce((select string_agg(name, ',' order by name) from expected_writes), '') as expected,
    coalesce((select string_agg(name, ',' order by name) from actual_writes), '') as actual
)
select
  'AUTH_WRITES' as assertion,
  case when expected = actual then 'PASS' else 'FAIL' end as result,
  'expected=[' || expected || ']' as expected_list,
  'actual=[' || actual || ']' as actual_list
from aw_cmp;

with actual_anon as (
  select distinct g.table_name || ':' || g.privilege_type as name
  from information_schema.role_table_grants g
  where g.table_schema = 'public'
    and g.grantee = 'anon'
    and g.privilege_type <> 'none'
),
anon_cmp as (
  select
    coalesce((select string_agg(name, ',' order by name) from actual_anon), '') as actual
)
select
  'ANON' as assertion,
  case when actual = '' then 'PASS' else 'FAIL' end as result,
  'expected=[]' as expected_list,
  'actual=[' || actual || ']' as actual_list
from anon_cmp;


-- DEFAULT_PRIVS — no default ACL in public (or global) grants anything to
-- anon or authenticated: the next migration's objects must not arrive granted.
with grants as (
  select distinct
    d.defaclobjtype::text || ':' || r.rolname || ':' || a.privilege_type as name
  from pg_default_acl d
  left join pg_namespace n on n.oid = d.defaclnamespace
  cross join lateral aclexplode(d.defaclacl) a
  join pg_roles r on r.oid = a.grantee
  where (n.nspname = 'public' or d.defaclnamespace = 0)
    and r.rolname in ('anon', 'authenticated')
)
select
  'DEFAULT_PRIVS' as assertion,
  case when count(*) = 0 then 'PASS' else 'FAIL' end as result,
  'expected=[]' as expected_list,
  'actual=[' || coalesce(string_agg(name, ',' order by name), '') || ']' as actual_list
from grants;

