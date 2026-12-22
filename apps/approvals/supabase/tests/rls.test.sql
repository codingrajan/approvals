-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/rls.test.sql — the approvals RLS + tenancy proof suite (S0).
--
-- Run by `scripts/migration-probe/run.sh <tree> --product approvals` on its throwaway cluster, every
-- migration applied, auth stub in place. Raises on the first failed check
-- (psql ON_ERROR_STOP) and prints one `NOTICE:  PASS <check>` per check that
-- holds. One transaction, rolled back.
--
-- Contract: docs/approvals/05-security-privacy.md §2 test 1 (two workspaces,
-- one row per table per workspace; A's admin sees only A's rows, every table)
-- and docs/approvals/packets/S0.md rulings 4–5. Acting as A's admin through
-- the `authenticated` role:
--   read:*      A sees its own rows and zero of B's (policy tables)
--   denied:*    service-only tables refuse SELECT outright (42501)
--   write:*     INSERT/UPDATE/DELETE refused on every table (S0 grants reads only)
--   anon:*      anon reads nothing, every table (42501)
--   helper:*    auth_workspace_id() resolves each admin to their own workspace
--   stranger:*  a signed-in user who administers no workspace reads zero rows everywhere (S2)
--   fk:*        a cross-workspace person/version reference is refused (23503)
--   once:*      a second action by the same seat on the same step/version is refused (23505)
--   coverage:*  the public table list is DERIVED from information_schema and
--               must equal the tested list — a new table without a row here
--               fails the suite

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

-- Runs one statement as `role_name` with `uid` as the JWT sub, as a Supabase
-- request would. Returns 'ok:<rows>' or 'err:<sqlstate>'.
create function pg_temp.run_as(role_name text, uid uuid, stmt text) returns text
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute stmt;
  get diagnostics n = row_count;
  reset role;
  return 'ok:' || n;
exception when others then
  reset role;
  return 'err:' || sqlstate;
end;
$$;

-- count(*) of `tbl` where `pred`, as `role_name`/`uid`: 'n:<count>' or 'err:<sqlstate>'.
create function pg_temp.count_as(role_name text, uid uuid, tbl text, pred text) returns text
language plpgsql as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  execute format('set local role %I', role_name);
  execute format('select count(*) from public.%I where %s', tbl, pred) into n;
  reset role;
  return 'n:' || n;
exception when others then
  reset role;
  return 'err:' || sqlstate;
end;
$$;

-- Runs `stmt` as the superuser: 'ok' or 'err:<sqlstate>'.
create function pg_temp.su(stmt text) returns text
language plpgsql as $$
begin
  execute stmt;
  return 'ok';
exception when others then
  return 'err:' || sqlstate;
end;
$$;

-- --------------------------------------------------------------------------
-- seed: workspaces A and B, one row of every table each (superuser, RLS bypassed)
-- --------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000a1', 'ops-a@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'ops-b@example.test');

insert into workspaces (id, name, slack_team_id, base_currency, plan) values
  ('00000000-0000-4000-8000-00000100000a', 'A Co', 'T0000000A', 'INR', 'team'),
  ('00000000-0000-4000-8000-00000100000b', 'B Co', 'T0000000B', 'USD', 'company');

insert into admins (user_id, workspace_id) values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000100000a'),
  ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-00000100000b');

insert into people (id, workspace_id, slack_user_id, email, display_name, manager_person_id) values
  ('00000000-0000-4000-8000-00000200000a', '00000000-0000-4000-8000-00000100000a', 'UA0000001', 'a1@example.test', 'A One', null),
  ('00000000-0000-4000-8000-00000200001a', '00000000-0000-4000-8000-00000100000a', 'UA0000002', 'a2@example.test', 'A Two', '00000000-0000-4000-8000-00000200000a'),
  ('00000000-0000-4000-8000-00000200000b', '00000000-0000-4000-8000-00000100000b', 'UB0000001', 'b1@example.test', 'B One', null),
  ('00000000-0000-4000-8000-00000200001b', '00000000-0000-4000-8000-00000100000b', 'UB0000002', 'b2@example.test', 'B Two', '00000000-0000-4000-8000-00000200000b');

insert into ooo_delegates (id, workspace_id, person_id, delegate_person_id, from_date, to_date, reason, created_by) values
  ('00000000-0000-4000-8000-00000300000a', '00000000-0000-4000-8000-00000100000a',
   '00000000-0000-4000-8000-00000200000a', '00000000-0000-4000-8000-00000200001a', '2026-10-01', '2026-10-05', 'leave',
   '00000000-0000-4000-8000-0000000000a1'),
  ('00000000-0000-4000-8000-00000300000b', '00000000-0000-4000-8000-00000100000b',
   '00000000-0000-4000-8000-00000200000b', '00000000-0000-4000-8000-00000200001b', '2026-10-01', '2026-10-05', 'leave',
   '00000000-0000-4000-8000-0000000000b1');

insert into templates (id, workspace_id, name, state, version, fields, routes, reminder_cadence) values
  ('00000000-0000-4000-8000-00000400000a', '00000000-0000-4000-8000-00000100000a', 'Spend request', 'published', 1, '[]', '[]', '{}'),
  ('00000000-0000-4000-8000-00000400000b', '00000000-0000-4000-8000-00000100000b', 'Spend request', 'published', 1, '[]', '[]', '{}');

insert into template_versions (workspace_id, template_id, version, snapshot) values
  ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000400000a', 1, '{}'),
  ('00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000400000b', 1, '{}');

insert into requests (id, workspace_id, template_id, template_version, ref, requester_person_id, submitted_via,
                      fields, amount, currency, chain_snapshot, state, current_step) values
  ('00000000-0000-4000-8000-00000500000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000400000a', 1,
   'APR-0001', '00000000-0000-4000-8000-00000200001a', 'slack', '{}', 50000, 'INR', '{}', 'open', 1),
  ('00000000-0000-4000-8000-00000500000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000400000b', 1,
   'APR-0001', '00000000-0000-4000-8000-00000200001b', 'slack', '{}', 900, 'USD', '{}', 'open', 1);

insert into request_versions (id, workspace_id, request_id, version, fields, chain_snapshot, submitted_by, state) values
  ('00000000-0000-4000-8000-00000600000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a', 1,
   '{}', '{}', '00000000-0000-4000-8000-00000200001a', 'open'),
  ('00000000-0000-4000-8000-00000600000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b', 1,
   '{}', '{}', '00000000-0000-4000-8000-00000200001b', 'open');

update requests set current_version_id = '00000000-0000-4000-8000-00000600000a'
 where id = '00000000-0000-4000-8000-00000500000a';
update requests set current_version_id = '00000000-0000-4000-8000-00000600000b'
 where id = '00000000-0000-4000-8000-00000500000b';

insert into step_notifications (id, workspace_id, request_id, version_id, step, person_id, channel, slack_channel_id, slack_message_ts) values
  ('00000000-0000-4000-8000-00000700000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
   '00000000-0000-4000-8000-00000600000a', 1, '00000000-0000-4000-8000-00000200000a', 'slack', 'D0000000A', '1727380000.000100'),
  ('00000000-0000-4000-8000-00000700000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b',
   '00000000-0000-4000-8000-00000600000b', 1, '00000000-0000-4000-8000-00000200000b', 'email', null, null);

insert into action_intents (id, workspace_id, request_id, version_id, step, person_id, action, source, source_ref) values
  ('00000000-0000-4000-8000-00000800000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
   '00000000-0000-4000-8000-00000600000a', 1, '00000000-0000-4000-8000-00000200000a', 'approve', 'slack', 'trigger-a'),
  ('00000000-0000-4000-8000-00000800000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b',
   '00000000-0000-4000-8000-00000600000b', 1, '00000000-0000-4000-8000-00000200000b', 'approve', 'email', 'token-b');

insert into step_actions (id, workspace_id, request_id, version_id, step, person_id, action, intent_id) values
  ('00000000-0000-4000-8000-00000900000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
   '00000000-0000-4000-8000-00000600000a', 1, '00000000-0000-4000-8000-00000200000a', 'approve',
   '00000000-0000-4000-8000-00000800000a'),
  ('00000000-0000-4000-8000-00000900000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b',
   '00000000-0000-4000-8000-00000600000b', 1, '00000000-0000-4000-8000-00000200000b', 'approve',
   '00000000-0000-4000-8000-00000800000b');

insert into action_tokens (id, workspace_id, request_id, step, person_id, token_hash, expires_at) values
  ('00000000-0000-4000-8000-00001000000a', '00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
   1, '00000000-0000-4000-8000-00000200000a', repeat('a', 64), now() + interval '2 days'),
  ('00000000-0000-4000-8000-00001000000b', '00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b',
   1, '00000000-0000-4000-8000-00000200000b', repeat('b', 64), now() + interval '2 days');

insert into audit_events (tenant_id, subject_id, version_id, action, actor_kind, actor_name) values
  ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
   '00000000-0000-4000-8000-00000600000a', 'submit', 'named_external', 'A Two'),
  ('00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b',
   '00000000-0000-4000-8000-00000600000b', 'submit', 'named_external', 'B Two');

insert into clocks (tenant_id, subject_id, kind, fire_at) values
  ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a', 'reminder', now() + interval '48 hours'),
  ('00000000-0000-4000-8000-00000100000b', '00000000-0000-4000-8000-00000500000b', 'reminder', now() + interval '48 hours');

insert into subscriptions (workspace_id, provider, ref, status) values
  ('00000000-0000-4000-8000-00000100000a', 'lemonsqueezy', 'sub_a', 'active'),
  ('00000000-0000-4000-8000-00000100000b', 'paddle', 'sub_b', 'active');

-- --------------------------------------------------------------------------
-- spec: every public table, its tenant column, and whether the browser may read it
-- --------------------------------------------------------------------------

create temp table spec (tbl text primary key, tenant_col text not null, readable boolean not null);
insert into spec values
  ('workspaces',         'id',           true),
  ('admins',             'workspace_id', true),
  ('people',             'workspace_id', true),
  ('ooo_delegates',      'workspace_id', true),
  ('templates',          'workspace_id', true),
  ('template_versions',  'workspace_id', true),
  ('requests',           'workspace_id', true),
  ('request_versions',   'workspace_id', true),
  ('step_notifications', 'workspace_id', true),
  ('step_actions',       'workspace_id', true),
  ('audit_events',       'tenant_id',    true),
  ('clocks',             'tenant_id',    true),
  ('subscriptions',      'workspace_id', true),
  ('action_intents',     'workspace_id', false),
  ('action_tokens',      'workspace_id', false);

-- --------------------------------------------------------------------------
-- coverage: the table list is derived, not stated
-- --------------------------------------------------------------------------

do $$
declare
  derived text;
  tested  text;
begin
  select string_agg(table_name, ',' order by table_name) into derived
    from information_schema.tables
   where table_schema = 'public' and table_type = 'BASE TABLE';
  select string_agg(tbl, ',' order by tbl) into tested from spec;
  perform pg_temp.check('coverage:tables_derived_equals_tested', derived = tested,
                        'derived [' || coalesce(derived, '') || '] tested [' || tested || ']');
end;
$$;

-- --------------------------------------------------------------------------
-- checks
-- --------------------------------------------------------------------------

do $$
declare
  s    record;
  ua   constant uuid := '00000000-0000-4000-8000-0000000000a1';
  wa   constant text := '''00000000-0000-4000-8000-00000100000a''';
  wb   constant text := '''00000000-0000-4000-8000-00000100000b''';
  r    text;
  n    bigint;
begin
  for s in select * from spec order by tbl loop
    execute format('select count(*) from public.%I where %I = %s', s.tbl, s.tenant_col, wb) into n;
    perform pg_temp.check('seeded:' || s.tbl || ':b_row_present', n >= 1, n::text);

    if s.readable then
      r := pg_temp.count_as('authenticated', ua, s.tbl, format('%I = %s', s.tenant_col, wa));
      perform pg_temp.check('read:' || s.tbl || ':own_rows_visible', r <> 'n:0' and r like 'n:%', r);
      r := pg_temp.count_as('authenticated', ua, s.tbl, format('%I = %s', s.tenant_col, wb));
      perform pg_temp.check('read:' || s.tbl || ':other_rows_invisible', r = 'n:0', r);
    else
      r := pg_temp.count_as('authenticated', ua, s.tbl, 'true');
      perform pg_temp.check('denied:' || s.tbl || ':select', r = 'err:42501', r);
    end if;

    r := pg_temp.run_as('authenticated', ua, format('insert into public.%I default values', s.tbl));
    perform pg_temp.check('write:' || s.tbl || ':insert_refused', r = 'err:42501', r);
    r := pg_temp.run_as('authenticated', ua,
           format('update public.%I set %I = %I where %I = %s', s.tbl, s.tenant_col, s.tenant_col, s.tenant_col, wa));
    perform pg_temp.check('write:' || s.tbl || ':update_refused', r = 'err:42501', r);
    r := pg_temp.run_as('authenticated', ua, format('delete from public.%I where %I = %s', s.tbl, s.tenant_col, wa));
    perform pg_temp.check('write:' || s.tbl || ':delete_refused', r = 'err:42501', r);

    r := pg_temp.count_as('anon', null, s.tbl, 'true');
    perform pg_temp.check('anon:' || s.tbl || ':select_refused', r = 'err:42501', r);
  end loop;
end;
$$;

-- helper: each admin resolves to their own workspace; a stranger to nothing.
do $$
declare
  got uuid;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000a1', true);
  got := auth_workspace_id();
  perform pg_temp.check('helper:admin_a_resolves_a', got = '00000000-0000-4000-8000-00000100000a', coalesce(got::text, 'null'));
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000b1', true);
  got := auth_workspace_id();
  perform pg_temp.check('helper:admin_b_resolves_b', got = '00000000-0000-4000-8000-00000100000b', coalesce(got::text, 'null'));
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-0000000000ff', true);
  got := auth_workspace_id();
  perform pg_temp.check('helper:stranger_resolves_null', got is null, coalesce(got::text, 'null'));
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

-- stranger: a signed-in Google account that administers no workspace (the
-- state every admin is in between sign-in and install linking, S15) sees
-- nothing — auth_workspace_id() is null and null matches no row.
do $$
declare
  s record;
  r text;
begin
  for s in select * from spec where readable order by tbl loop
    r := pg_temp.count_as('authenticated', '00000000-0000-4000-8000-0000000000ff', s.tbl, 'true');
    perform pg_temp.check('stranger:' || s.tbl || ':reads_nothing', r = 'n:0', r);
  end loop;
end;
$$;

-- fk: no reference crosses a workspace, even written by the superuser (05 §9).
do $$
declare
  r text;
begin
  r := pg_temp.su($s$update public.people set manager_person_id = '00000000-0000-4000-8000-00000200000b'
                   where id = '00000000-0000-4000-8000-00000200001a'$s$);
  perform pg_temp.check('fk:manager_in_other_workspace_refused', r = 'err:23503', r);

  r := pg_temp.su($s$insert into public.ooo_delegates (workspace_id, person_id, delegate_person_id, from_date, to_date, reason, created_by)
                   values ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000200000a',
                           '00000000-0000-4000-8000-00000200000b', '2026-11-01', '2026-11-02', 'x',
                           '00000000-0000-4000-8000-0000000000a1')$s$);
  perform pg_temp.check('fk:delegate_in_other_workspace_refused', r = 'err:23503', r);

  r := pg_temp.su($s$insert into public.step_actions (workspace_id, request_id, version_id, step, person_id, action)
                   values ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
                           '00000000-0000-4000-8000-00000600000a', 2, '00000000-0000-4000-8000-00000200000b', 'approve')$s$);
  perform pg_temp.check('fk:seat_in_other_workspace_refused', r = 'err:23503', r);

  r := pg_temp.su($s$update public.requests set current_version_id = '00000000-0000-4000-8000-00000600000b'
                   where id = '00000000-0000-4000-8000-00000500000a'$s$);
  perform pg_temp.check('fk:current_version_of_other_request_refused', r = 'err:23503', r);

  r := pg_temp.su($s$insert into public.request_versions (workspace_id, request_id, version, supersedes_version_id, fields, chain_snapshot, submitted_by, state)
                   values ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a', 2,
                           '00000000-0000-4000-8000-00000600000b', '{}', '{}', '00000000-0000-4000-8000-00000200001a', 'open')$s$);
  perform pg_temp.check('fk:supersedes_version_of_other_request_refused', r = 'err:23503', r);
end;
$$;

-- once: the D-041 idempotency claim, enforced by the table, not the handler.
do $$
declare
  r text;
begin
  r := pg_temp.su($s$insert into public.step_actions (workspace_id, request_id, version_id, step, person_id, action)
                   values ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
                           '00000000-0000-4000-8000-00000600000a', 1, '00000000-0000-4000-8000-00000200000a', 'approve')$s$);
  perform pg_temp.check('once:second_action_same_seat_step_version_refused', r = 'err:23505', r);

  r := pg_temp.su($s$insert into public.step_actions (workspace_id, request_id, version_id, step, person_id, action)
                   values ('00000000-0000-4000-8000-00000100000a', '00000000-0000-4000-8000-00000500000a',
                           '00000000-0000-4000-8000-00000600000a', 2, '00000000-0000-4000-8000-00000200001a', 'reject')$s$);
  perform pg_temp.check('once:reject_without_comment_refused', r = 'err:23514', r);
end;
$$;

rollback;
