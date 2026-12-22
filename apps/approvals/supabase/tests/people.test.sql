-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/people.test.sql — people, manager map, OOO registry RPCs (S3).
--
-- Run by `scripts/migration-probe/run.sh <tree> --product approvals`. Raises on the first failed check and
-- prints `NOTICE:  PASS <check>` per check that holds. One transaction, rolled back.
--
-- Contract: docs/approvals/packets/S3.md rulings 2–4, AP-D-009.
--   fn:*        every RPC security definer, search_path pinned, EXECUTE exactly
--               where the packet says (admin RPCs: authenticated; sync: service_role)
--   add:*       add_person — admin-only, workspace from the caller, audited
--   mgr:*       set_manager — admin-only, same-workspace only, self stored (D-028), audited
--   ooo:*       set_ooo_delegate / remove_ooo_delegate — dates, overlap, no chains, audited
--   sync:*      sync_slack_person — service_role only, tenancy from the team id, upsert
--   chain:*     every settings event sits on its workspace's chain, and only there

\set ON_ERROR_STOP on
\set QUIET on

begin;

create function pg_temp.check(name text, ok boolean, detail text default '') returns void
language plpgsql as $$
begin
  if ok is distinct from true then
    raise exception 'FAIL %: %', name, detail;
  end if;
  raise notice 'PASS %', name;
end;
$$;

-- Evaluates `expr` (an RPC call) as `role_name` with `uid` as the JWT sub.
-- Returns 'ok:<result>' or 'err:<sqlstate>'.
create function pg_temp.call_as(role_name text, uid uuid, expr text) returns text
language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute 'select (' || expr || ')::text' into r;
  reset role;
  return 'ok:' || coalesce(r, '');
exception when others then
  reset role;
  return 'err:' || sqlstate;
end;
$$;

-- audit rows on workspace `ws`'s settings chain with action `act`
create function pg_temp.events(ws uuid, act text) returns bigint
language sql as $$
  select count(*) from public.audit_events
   where tenant_id = ws and subject_id = ws and version_id is null and action = act
$$;

-- --------------------------------------------------------------------------
-- seed (superuser)
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'ops-a@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'ops-b@example.test'),
  ('00000000-0000-4000-8000-0000000000ff', 'stranger@example.test');

insert into workspaces (id, name, slack_team_id, base_currency) values
  ('00000000-0000-4000-8000-00000100000a', 'A Co', 'T0000000A', 'INR'),
  ('00000000-0000-4000-8000-00000100000b', 'B Co', 'T0000000B', 'USD');

insert into admins (user_id, workspace_id) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000100000a'),
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-00000100000b');

insert into people (id, workspace_id, slack_user_id, email, display_name) values
  ('00000000-0000-4000-8000-0000020000a1', '00000000-0000-4000-8000-00000100000a', 'UA0000001', 'a1@example.test', 'A One'),
  ('00000000-0000-4000-8000-0000020000a2', '00000000-0000-4000-8000-00000100000a', 'UA0000002', 'a2@example.test', 'A Two'),
  ('00000000-0000-4000-8000-0000020000a3', '00000000-0000-4000-8000-00000100000a', 'UA0000003', 'a3@example.test', 'A Three'),
  ('00000000-0000-4000-8000-0000020000a4', '00000000-0000-4000-8000-00000100000a', 'UA0000004', 'a4@example.test', 'A Four'),
  ('00000000-0000-4000-8000-0000020000b1', '00000000-0000-4000-8000-00000100000b', 'UB0000001', 'b1@example.test', 'B One');

-- --------------------------------------------------------------------------
-- fn: definer, pinned, EXECUTE exactly where intended
-- --------------------------------------------------------------------------

do $$
declare
  f record;
  admin_fns constant text[] := array['add_person', 'set_manager', 'set_ooo_delegate', 'remove_ooo_delegate'];
  n int := 0;
begin
  for f in
    select p.oid, p.proname, p.prosecdef, p.proconfig
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname = any (admin_fns || array['sync_slack_person'])
  loop
    n := n + 1;
    perform pg_temp.check('fn:' || f.proname || ':security_definer', f.prosecdef);
    perform pg_temp.check('fn:' || f.proname || ':search_path_empty',
      coalesce('search_path=""' = any (f.proconfig), false), coalesce(array_to_string(f.proconfig, ','), 'none'));
    perform pg_temp.check('fn:' || f.proname || ':anon_no_execute', not has_function_privilege('anon', f.oid, 'EXECUTE'));
    if f.proname = any (admin_fns) then
      perform pg_temp.check('fn:' || f.proname || ':authenticated_execute',
        has_function_privilege('authenticated', f.oid, 'EXECUTE'));
    else
      perform pg_temp.check('fn:' || f.proname || ':authenticated_no_execute',
        not has_function_privilege('authenticated', f.oid, 'EXECUTE'));
      perform pg_temp.check('fn:' || f.proname || ':service_role_execute',
        has_function_privilege('service_role', f.oid, 'EXECUTE'));
    end if;
  end loop;
  perform pg_temp.check('fn:all_five_exist', n = 5, n::text);
end;
$$;

-- --------------------------------------------------------------------------
-- add_person
-- --------------------------------------------------------------------------

do $$
declare
  ua constant uuid := '00000000-0000-4000-8000-0000000000a1';
  ub constant uuid := '00000000-0000-4000-8000-0000000000b1';
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  r text;
  new_id uuid;
  e record;
begin
  r := pg_temp.call_as('authenticated', ua, $s$public.add_person('Rita Email', 'Rita@Vendor.example')$s$);
  perform pg_temp.check('add:admin_adds', r like 'ok:%' and length(r) = 39, r);
  new_id := substr(r, 4)::uuid;
  perform pg_temp.check('add:row_in_callers_workspace',
    exists (select 1 from public.people where id = new_id and workspace_id = wa
            and email = 'Rita@Vendor.example' and slack_user_id is null));
  select * into e from public.audit_events
   where tenant_id = wa and subject_id = wa and action = 'approvals.person_added' order by seq desc limit 1;
  perform pg_temp.check('add:audited',
    e.actor_kind = 'authenticated' and e.actor_id = ua and e.actor_email = 'ops-a@example.test'
    and e.actor_name = 'ops-a@example.test' and e.meta ->> 'person_id' = new_id::text,
    coalesce(e.meta::text, 'no event'));

  r := pg_temp.call_as('authenticated', ua, $s$public.add_person('Rita Again', 'rita@vendor.EXAMPLE')$s$);
  perform pg_temp.check('add:duplicate_email_in_workspace_refused', r = 'err:23505', r);
  r := pg_temp.call_as('authenticated', ub, $s$public.add_person('Rita in B', 'rita@vendor.example')$s$);
  perform pg_temp.check('add:same_email_other_workspace_allowed', r like 'ok:%', r);
  r := pg_temp.call_as('authenticated', ua, $s$public.add_person('  ', 'x@vendor.example')$s$);
  perform pg_temp.check('add:blank_name_refused', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua, $s$public.add_person('No Email', null)$s$);
  perform pg_temp.check('add:email_required', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000ff',
                       $s$public.add_person('Sneaky', 's@vendor.example')$s$);
  perform pg_temp.check('add:non_admin_refused', r = 'err:42501', r);
  r := pg_temp.call_as('anon', null, $s$public.add_person('Anon', 'anon@vendor.example')$s$);
  perform pg_temp.check('add:anon_refused', r = 'err:42501', r);
end;
$$;

-- --------------------------------------------------------------------------
-- set_manager
-- --------------------------------------------------------------------------

do $$
declare
  ua constant uuid := '00000000-0000-4000-8000-0000000000a1';
  ub constant uuid := '00000000-0000-4000-8000-0000000000b1';
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  r text;
  before bigint := pg_temp.events('00000000-0000-4000-8000-00000100000a', 'approvals.manager_set');
  e record;
begin
  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000a2',
                                               '00000000-0000-4000-8000-0000020000a1', 'org chart v1')$s$);
  perform pg_temp.check('mgr:admin_sets', r = 'ok:', r);
  perform pg_temp.check('mgr:stored', (select manager_person_id = '00000000-0000-4000-8000-0000020000a1'
                                         from public.people where id = '00000000-0000-4000-8000-0000020000a2'));
  select * into e from public.audit_events
   where tenant_id = wa and subject_id = wa and action = 'approvals.manager_set' order by seq desc limit 1;
  perform pg_temp.check('mgr:audited_with_before_after',
    e.actor_id = ua and e.reason = 'org chart v1'
    and e.meta ->> 'person_id' = '00000000-0000-4000-8000-0000020000a2'
    and e.meta -> 'from' = 'null'::jsonb
    and e.meta ->> 'to' = '00000000-0000-4000-8000-0000020000a1',
    coalesce(e.meta::text, 'no event'));

  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000a1',
                                               '00000000-0000-4000-8000-0000020000a1', null)$s$);
  perform pg_temp.check('mgr:self_edge_stored_not_refused', r = 'ok:', r);
  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000a2', null, 'left')$s$);
  perform pg_temp.check('mgr:null_clears', r = 'ok:' and (select manager_person_id is null from public.people
                                         where id = '00000000-0000-4000-8000-0000020000a2'), r);
  perform pg_temp.check('mgr:three_events_written',
    pg_temp.events(wa, 'approvals.manager_set') = before + 3);

  -- clearing needs no manager row, so no foreign key stands behind this one
  -- (first of the cross-workspace checks, so a mutation must bite here):
  -- only the RPC's own workspace check refuses it
  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000b1', null, null)$s$);
  perform pg_temp.check('mgr:clear_in_other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000a2',
                                               '00000000-0000-4000-8000-0000020000b1', null)$s$);
  perform pg_temp.check('mgr:manager_in_other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ua, $s$public.set_manager('00000000-0000-4000-8000-0000020000b1',
                                               '00000000-0000-4000-8000-0000020000a1', null)$s$);
  perform pg_temp.check('mgr:person_in_other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ub, $s$public.set_manager('00000000-0000-4000-8000-0000020000a3',
                                               '00000000-0000-4000-8000-0000020000a1', null)$s$);
  perform pg_temp.check('mgr:other_admin_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000ff',
         $s$public.set_manager('00000000-0000-4000-8000-0000020000a3', '00000000-0000-4000-8000-0000020000a1', null)$s$);
  perform pg_temp.check('mgr:non_admin_refused', r = 'err:42501', r);
  perform pg_temp.check('mgr:refusals_wrote_nothing',
    pg_temp.events(wa, 'approvals.manager_set') = before + 3
    and (select manager_person_id is null from public.people where id = '00000000-0000-4000-8000-0000020000a3'));
end;
$$;

-- --------------------------------------------------------------------------
-- set_ooo_delegate / remove_ooo_delegate
-- --------------------------------------------------------------------------

do $$
declare
  ua constant uuid := '00000000-0000-4000-8000-0000000000a1';
  ub constant uuid := '00000000-0000-4000-8000-0000000000b1';
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  a1 constant text := '''00000000-0000-4000-8000-0000020000a1''';
  a2 constant text := '''00000000-0000-4000-8000-0000020000a2''';
  a3 constant text := '''00000000-0000-4000-8000-0000020000a3''';
  a4 constant text := '''00000000-0000-4000-8000-0000020000a4''';
  b1 constant text := '''00000000-0000-4000-8000-0000020000b1''';
  r text;
  reg uuid;
  e record;
begin
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a1, a2, '2026-10-01', '2026-10-05', 'annual leave'));
  perform pg_temp.check('ooo:admin_registers', r like 'ok:%' and length(r) = 39, r);
  reg := substr(r, 4)::uuid;
  select * into e from public.audit_events
   where tenant_id = wa and subject_id = wa and action = 'approvals.ooo_registered' order by seq desc limit 1;
  perform pg_temp.check('ooo:registration_audited',
    e.actor_id = ua and e.reason = 'annual leave' and e.meta ->> 'registration_id' = reg::text
    and e.meta ->> 'from_date' = '2026-10-01' and e.meta ->> 'to_date' = '2026-10-05'
    and e.meta ->> 'delegate_person_id' = '00000000-0000-4000-8000-0000020000a2',
    coalesce(e.meta::text, 'no event'));

  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a1, a3, '2026-10-05', '2026-10-07', 'x'));
  perform pg_temp.check('ooo:overlap_same_person_refused', r = 'err:23P01', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a1, a3, '2026-10-06', '2026-10-07', 'extended'));
  perform pg_temp.check('ooo:adjacent_dates_allowed', r like 'ok:%', r);

  -- no chains: A2 covers A1 on 1–5 Oct, so A2 cannot be away then …
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a2, a4, '2026-10-03', '2026-10-04', 'x'));
  perform pg_temp.check('ooo:delegate_cannot_be_away_while_covering', r = 'err:23P01', r);
  -- … and someone away cannot be named as a delegate over their absence.
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a4, a1, '2026-10-02', '2026-10-02', 'x'));
  perform pg_temp.check('ooo:away_person_cannot_be_named_delegate', r = 'err:23P01', r);

  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, a4, '2026-10-09', '2026-10-08', 'x'));
  perform pg_temp.check('ooo:reversed_dates_refused', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, a3, '2026-10-08', '2026-10-09', 'x'));
  perform pg_temp.check('ooo:self_delegate_refused', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, a4, '2026-10-08', '2026-10-09', ' '));
  perform pg_temp.check('ooo:blank_reason_refused', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, b1, '2026-10-08', '2026-10-09', 'x'));
  perform pg_temp.check('ooo:delegate_in_other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ub, format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, a4, '2026-10-08', '2026-10-09', 'x'));
  perform pg_temp.check('ooo:other_admin_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000ff', format(
         'public.set_ooo_delegate(%s, %s, %L, %L, %L)', a3, a4, '2026-10-08', '2026-10-09', 'x'));
  perform pg_temp.check('ooo:non_admin_refused', r = 'err:42501', r);

  r := pg_temp.call_as('authenticated', ub, format('public.remove_ooo_delegate(%L, %L)', reg, 'x'));
  perform pg_temp.check('ooo:other_admin_cannot_remove', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ua, format('public.remove_ooo_delegate(%L, %L)', reg, 'trip cancelled'));
  perform pg_temp.check('ooo:admin_removes', r = 'ok:' and not exists (select 1 from public.ooo_delegates where id = reg), r);
  select * into e from public.audit_events
   where tenant_id = wa and subject_id = wa and action = 'approvals.ooo_removed' order by seq desc limit 1;
  perform pg_temp.check('ooo:removal_audited',
    e.actor_id = ua and e.reason = 'trip cancelled' and e.meta ->> 'registration_id' = reg::text
    and e.meta ->> 'person_id' = '00000000-0000-4000-8000-0000020000a1',
    coalesce(e.meta::text, 'no event'));
  r := pg_temp.call_as('authenticated', ua, format('public.remove_ooo_delegate(%L, %L)', reg, 'again'));
  perform pg_temp.check('ooo:remove_unknown_refused', r = 'err:P0002', r);

  perform pg_temp.check('ooo:events_enumerated',
    pg_temp.events(wa, 'approvals.ooo_registered') = 2 and pg_temp.events(wa, 'approvals.ooo_removed') = 1,
    pg_temp.events(wa, 'approvals.ooo_registered') || '/' || pg_temp.events(wa, 'approvals.ooo_removed'));
end;
$$;

-- --------------------------------------------------------------------------
-- sync_slack_person (service_role; tenancy from the team id)
-- --------------------------------------------------------------------------

do $$
declare
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  r1 text;
  r2 text;
  r text;
  before bigint := pg_temp.events('00000000-0000-4000-8000-00000100000a', 'approvals.person_synced');
begin
  r1 := pg_temp.call_as('service_role', null, $s$public.sync_slack_person('T0000000A', 'UNEW00001', 'New Person')$s$);
  perform pg_temp.check('sync:creates_in_team_workspace',
    r1 like 'ok:%' and exists (select 1 from public.people where id = substr(r1, 4)::uuid
                                and workspace_id = wa and slack_user_id = 'UNEW00001'), r1);
  r2 := pg_temp.call_as('service_role', null, $s$public.sync_slack_person('T0000000A', 'UNEW00001', 'New Person')$s$);
  perform pg_temp.check('sync:idempotent_same_id', r2 = r1, r2);
  perform pg_temp.check('sync:unchanged_name_writes_no_event',
    pg_temp.events(wa, 'approvals.person_synced') = before + 1);
  r := pg_temp.call_as('service_role', null, $s$public.sync_slack_person('T0000000A', 'UNEW00001', 'N. Person')$s$);
  perform pg_temp.check('sync:rename_updates_and_audits',
    r = r1 and pg_temp.events(wa, 'approvals.person_synced') = before + 2
    and (select display_name = 'N. Person' from public.people where id = substr(r1, 4)::uuid), r);
  perform pg_temp.check('sync:actor_is_system',
    (select bool_and(actor_kind = 'system' and actor_id is null) from public.audit_events
      where tenant_id = wa and action = 'approvals.person_synced'));
  r := pg_temp.call_as('service_role', null, $s$public.sync_slack_person('T00UNKNWN', 'UNEW00002', 'Nobody')$s$);
  perform pg_temp.check('sync:unknown_team_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000a1',
                       $s$public.sync_slack_person('T0000000A', 'UNEW00003', 'Via browser')$s$);
  perform pg_temp.check('sync:browser_refused', r = 'err:42501', r);
end;
$$;

-- --------------------------------------------------------------------------
-- chain: every settings event is on its own workspace's chain, and it recomputes
-- --------------------------------------------------------------------------

do $$
declare
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  wb constant uuid := '00000000-0000-4000-8000-00000100000b';
  n_a bigint;
  n_b bigint;
begin
  select count(*) into n_a from public.audit_events where tenant_id = wa;
  select count(*) into n_b from public.audit_events where tenant_id = wb;
  perform pg_temp.check('chain:a_events_all_on_a_chain',
    n_a > 0 and n_a = (select count(*) from public.audit_events where tenant_id = wa and subject_id = wa),
    n_a::text);
  perform pg_temp.check('chain:b_holds_only_its_own_add', n_b = 1, n_b::text);
  perform pg_temp.check('chain:a_seq_contiguous',
    (select max(seq) = count(*) and min(seq) = 1 from public.audit_events where subject_id = wa));
end;
$$;

rollback;
