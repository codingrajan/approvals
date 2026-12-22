-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/templates.test.sql — draft / publish / immutable versions (S4).
--
-- Run by `scripts/migration-probe/run.sh <tree> --product approvals`. Raises on
-- the first failed check and prints `NOTICE:  PASS <check>` per check that
-- holds. One transaction, rolled back.
--
-- Contract: docs/approvals/packets/S4.md rulings 3–5, AP-D-011.
--   fn:*        RPCs security definer, search_path pinned, authenticated EXECUTE, anon none
--   create:*    create_template — admin-only, workspace from the caller, a draft at v0, audited
--   draft:*     save_template_draft — admin, own workspace, shape of the columns only, not audited
--   publish:*   publish_template — structural check, version bump, snapshot, audited
--   routes:*    publish refuses route structure the compiler cannot use, and any seat or
--               delegate that is not a person of this workspace (tenancy: routes are jsonb) (S5)
--   frozen:*    a published snapshot never changes: later drafts and publishes leave it
--               byte-identical, and no API role (service_role included) can update/delete it

\set ON_ERROR_STOP on
\set QUIET on

begin;

alter role service_role bypassrls;

create function pg_temp.check(name text, ok boolean, detail text default '') returns void
language plpgsql as $$
begin
  if ok is distinct from true then
    raise exception 'FAIL %: %', name, detail;
  end if;
  raise notice 'PASS %', name;
end;
$$;

-- Evaluates `expr` as `role_name` with `uid` as the JWT sub: 'ok:<result>' or 'err:<sqlstate>'.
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

-- Runs a statement as `role_name`: 'ok:<rows>' or 'err:<sqlstate>'.
create function pg_temp.run_as(role_name text, stmt text) returns text
language plpgsql as $$
declare
  n bigint;
begin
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

insert into people (id, workspace_id, display_name) values
  ('00000000-0000-4000-8000-0000020000a1', '00000000-0000-4000-8000-00000100000a', 'A One'),
  ('00000000-0000-4000-8000-0000020000a2', '00000000-0000-4000-8000-00000100000a', 'A Two'),
  ('00000000-0000-4000-8000-0000020000b1', '00000000-0000-4000-8000-00000100000b', 'B One');

create temp table t (name text primary key, id uuid);
grant all on t to public;

-- --------------------------------------------------------------------------
-- fn
-- --------------------------------------------------------------------------

do $$
declare
  f record;
  n int := 0;
begin
  for f in
    select p.oid, p.proname, p.prosecdef, p.proconfig
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname in ('create_template', 'save_template_draft', 'publish_template')
  loop
    n := n + 1;
    perform pg_temp.check('fn:' || f.proname || ':security_definer', f.prosecdef);
    perform pg_temp.check('fn:' || f.proname || ':search_path_empty',
      coalesce('search_path=""' = any (f.proconfig), false));
    perform pg_temp.check('fn:' || f.proname || ':authenticated_execute',
      has_function_privilege('authenticated', f.oid, 'EXECUTE'));
    perform pg_temp.check('fn:' || f.proname || ':anon_no_execute',
      not has_function_privilege('anon', f.oid, 'EXECUTE'));
  end loop;
  perform pg_temp.check('fn:all_three_exist', n = 3, n::text);
end;
$$;

-- --------------------------------------------------------------------------
-- create / draft
-- --------------------------------------------------------------------------

do $$
declare
  ua constant uuid := '00000000-0000-4000-8000-0000000000a1';
  wa constant uuid := '00000000-0000-4000-8000-00000100000a';
  v1 constant text := $j$[{"key":"vendor","type":"short_text","label":"Vendor","required":true},
                          {"key":"amount","type":"amount","label":"Amount","required":true}]$j$;
  r text;
  tid uuid;
  e record;
begin
  r := pg_temp.call_as('authenticated', ua,
         format('public.create_template(%L, %L::jsonb, %L::jsonb, %L::jsonb)', 'Spend request', v1, '[]', '{}'));
  perform pg_temp.check('create:admin_creates', r like 'ok:%' and length(r) = 39, r);
  tid := substr(r, 4)::uuid;
  insert into t values ('spend', tid);
  perform pg_temp.check('create:draft_v0_in_callers_workspace',
    exists (select 1 from public.templates where id = tid and workspace_id = wa
            and state = 'draft' and version = 0 and fields = v1::jsonb));
  select * into e from public.audit_events where subject_id = tid and action = 'approvals.template_created';
  perform pg_temp.check('create:audited_on_template_chain',
    e.tenant_id = wa and e.seq = 1 and e.actor_id = ua and e.meta ->> 'name' = 'Spend request',
    coalesce(e.meta::text, 'no event'));

  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000ff',
         format('public.create_template(%L, %L::jsonb, %L::jsonb, %L::jsonb)', 'X', v1, '[]', '{}'));
  perform pg_temp.check('create:non_admin_refused', r = 'err:42501', r);
  r := pg_temp.call_as('authenticated', ua,
         format('public.create_template(%L, %L::jsonb, %L::jsonb, %L::jsonb)', ' ', v1, '[]', '{}'));
  perform pg_temp.check('create:blank_name_refused', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua,
         format('public.create_template(%L, %L::jsonb, %L::jsonb, %L::jsonb)', 'X', '{}', '[]', '{}'));
  perform pg_temp.check('create:fields_must_be_array', r = 'err:22023', r);

  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)',
         tid, 'Spend request', '[{"key":"half","type":"select"}]', '[]', '{"every_hours":48}'));
  perform pg_temp.check('draft:incomplete_draft_saves', r = 'ok:'
    and (select fields = '[{"key":"half","type":"select"}]'::jsonb from public.templates where id = tid), r);
  perform pg_temp.check('draft:not_audited',
    (select count(*) from public.audit_events where subject_id = tid) = 1);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000b1', format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Mine', v1, '[]', '{}'));
  perform pg_temp.check('draft:other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Spend request', v1, '{}', '{}'));
  perform pg_temp.check('draft:routes_must_be_array', r = 'err:22023', r);
  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Spend request', v1, '[]', '[]'));
  perform pg_temp.check('draft:cadence_must_be_object', r = 'err:22023', r);
end;
$$;

-- --------------------------------------------------------------------------
-- publish: structure refused, then v1, then v2 with v1 frozen
-- --------------------------------------------------------------------------

do $$
declare
  ua  constant uuid := '00000000-0000-4000-8000-0000000000a1';
  wa  constant uuid := '00000000-0000-4000-8000-00000100000a';
  tid constant uuid := (select id from t where name = 'spend');
  good constant text := $j$[{"key":"vendor","type":"short_text","label":"Vendor","required":true},
                            {"key":"amount","type":"amount","label":"Amount","required":true}]$j$;
  rm   constant text := '[{"steps":[{"seats":[{"target":{"kind":"requester_manager"}}]}]}]';
  bad record;
  r text;
  snap1 jsonb;
  e record;
begin
  -- the draft saved above is incomplete: its select has no label
  r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
  perform pg_temp.check('publish:incomplete_draft_refused', r = 'err:22023', r);

  for bad in select * from (values
      ('empty',        '[]'),
      ('unknown_type', '[{"key":"f","type":"file","label":"File","required":true}]'),
      ('bad_key',      '[{"key":"Vendor","type":"short_text","label":"V","required":true}]'),
      ('dup_key',      '[{"key":"a","type":"date","label":"A","required":true},{"key":"a","type":"link","label":"B","required":true}]'),
      ('no_label',     '[{"key":"a","type":"date","label":" ","required":true}]'),
      ('not_object',   '["a"]')) v (why, fields)
  loop
    r := pg_temp.call_as('authenticated', ua, format(
           'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Spend request', bad.fields, rm, '{}'));
    r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
    perform pg_temp.check('publish:refuses_' || bad.why, r = 'err:22023', r);
  end loop;
  perform pg_temp.check('publish:refusals_left_no_version',
    (select version = 0 and state = 'draft' from public.templates where id = tid)
    and not exists (select 1 from public.template_versions where template_id = tid));

  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Spend request', good, rm, '{"every_hours":48,"max":2}'));
  r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
  perform pg_temp.check('publish:first_is_v1', r = 'ok:1', r);
  select snapshot into snap1 from public.template_versions where template_id = tid and version = 1;
  perform pg_temp.check('publish:snapshot_is_the_draft',
    snap1 = jsonb_build_object('name', 'Spend request', 'fields', good::jsonb, 'routes', rm::jsonb,
                               'reminder_cadence', '{"every_hours":48,"max":2}'::jsonb),
    coalesce(snap1::text, 'none'));
  perform pg_temp.check('publish:template_marked_published',
    (select state = 'published' and version = 1 and published_by = ua and published_at is not null
       from public.templates where id = tid));
  perform pg_temp.check('publish:version_row_stamped',
    (select published_by = ua and workspace_id = wa from public.template_versions where template_id = tid and version = 1));
  select * into e from public.audit_events where subject_id = tid and action = 'approvals.template_published';
  perform pg_temp.check('publish:audited_with_version',
    e.tenant_id = wa and e.actor_id = ua and e.actor_email = 'ops-a@example.test' and (e.meta ->> 'version')::int = 1,
    coalesce(e.meta::text, 'no event'));

  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000b1', format('public.publish_template(%L)', tid));
  perform pg_temp.check('publish:other_workspace_refused', r = 'err:P0002', r);
  r := pg_temp.call_as('authenticated', '00000000-0000-4000-8000-0000000000ff', format('public.publish_template(%L)', tid));
  perform pg_temp.check('publish:non_admin_refused', r = 'err:42501', r);

  -- edit and republish: v2 exists, v1 is untouched (02 §7: in-flight requests keep their chain)
  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Spend request (2026)',
         '[{"key":"vendor","type":"short_text","label":"Supplier","required":true}]', rm, '{}'));
  perform pg_temp.check('frozen:draft_edit_leaves_v1', (select snapshot = snap1 from public.template_versions
                                                         where template_id = tid and version = 1));
  r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
  perform pg_temp.check('publish:second_is_v2', r = 'ok:2', r);
  perform pg_temp.check('frozen:v1_byte_identical_after_v2',
    (select snapshot = snap1 from public.template_versions where template_id = tid and version = 1)
    and (select snapshot ->> 'name' = 'Spend request (2026)' from public.template_versions
          where template_id = tid and version = 2));
  perform pg_temp.check('publish:audit_chain_create_then_two_publishes',
    (select string_agg(action || '@' || seq, ',' order by seq) from public.audit_events where subject_id = tid)
    = 'approvals.template_created@1,approvals.template_published@2,approvals.template_published@3');
end;
$$;

-- --------------------------------------------------------------------------
-- routes (S5): structure the compiler needs, and people of this workspace only
-- --------------------------------------------------------------------------

do $$
declare
  ua  constant uuid := '00000000-0000-4000-8000-0000000000a1';
  f   constant text := '[{"key":"when","type":"date","label":"When","required":true}]';
  tid uuid;
  bad record;
  r   text;
  before int;
begin
  r := pg_temp.call_as('authenticated', ua,
         format('public.create_template(%L, %L::jsonb, %L::jsonb, %L::jsonb)', 'Routes probe', f, '[]', '{}'));
  tid := substr(r, 4)::uuid;

  for bad in select * from (values
      ('empty',             '[]'),
      ('band_not_object',   '["x"]'),
      ('band_no_steps',     '[{"steps":[]}]'),
      ('step_no_seats',     '[{"steps":[{"seats":[]}]}]'),
      ('unknown_target',    '[{"steps":[{"seats":[{"target":{"kind":"team"}}]}]}]'),
      ('person_not_uuid',   '[{"steps":[{"seats":[{"target":{"kind":"person","person_id":"x"}}]}]}]'),
      ('person_unknown',    '[{"steps":[{"seats":[{"target":{"kind":"person","person_id":"00000000-0000-4000-8000-0000020000ff"}}]}]}]'),
      ('person_other_ws',   '[{"steps":[{"seats":[{"target":{"kind":"person","person_id":"00000000-0000-4000-8000-0000020000b1"}}]}]}]'),
      ('delegate_other_ws', '[{"steps":[{"seats":[{"target":{"kind":"requester_manager"},"delegate_person_id":"00000000-0000-4000-8000-0000020000b1"}]}]}]'))
      v (why, routes)
  loop
    r := pg_temp.call_as('authenticated', ua, format(
           'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Routes probe', f, bad.routes, '{}'));
    r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
    perform pg_temp.check('routes:refuses_' || bad.why, r = 'err:22023', r);
  end loop;
  perform pg_temp.check('routes:refusals_left_no_version',
    not exists (select 1 from public.template_versions where template_id = tid));

  r := pg_temp.call_as('authenticated', ua, format(
         'public.save_template_draft(%L, %L, %L::jsonb, %L::jsonb, %L::jsonb)', tid, 'Routes probe', f,
         '[{"steps":[{"seats":[{"target":{"kind":"person","person_id":"00000000-0000-4000-8000-0000020000a1"},'
         || '"delegate_person_id":"00000000-0000-4000-8000-0000020000a2"}]},'
         || '{"seats":[{"target":{"kind":"requester_manager"}}]}]}]', '{}'));
  r := pg_temp.call_as('authenticated', ua, format('public.publish_template(%L)', tid));
  perform pg_temp.check('routes:own_people_and_manager_publish', r = 'ok:1', r);
end;
$$;

-- --------------------------------------------------------------------------
-- frozen: no API role can rewrite a snapshot
-- --------------------------------------------------------------------------

do $$
declare
  tid constant uuid := (select id from t where name = 'spend');
  rl  text;
  op  text;
  r   text;
begin
  foreach rl in array array['anon', 'authenticated', 'service_role'] loop
    foreach op in array array['UPDATE', 'DELETE', 'TRUNCATE'] loop
      perform pg_temp.check(format('frozen:%s:no_%s_privilege', rl, lower(op)),
        not has_table_privilege(rl, 'public.template_versions', op));
    end loop;
  end loop;
  r := pg_temp.run_as('service_role', format(
         'update public.template_versions set snapshot = %L where template_id = %L', '{}', tid));
  perform pg_temp.check('frozen:service_role_update_refused', r = 'err:42501', r);
  r := pg_temp.run_as('service_role', format('delete from public.template_versions where template_id = %L', tid));
  perform pg_temp.check('frozen:service_role_delete_refused', r = 'err:42501', r);
  perform pg_temp.check('frozen:both_versions_intact',
    (select count(*) = 2 from public.template_versions where template_id = tid));
end;
$$;

rollback;
