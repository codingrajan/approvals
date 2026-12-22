-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- supabase/tests/audit.test.sql — the kernel audit log's properties on approvals' schema (S2).
--
-- Run by `scripts/migration-probe/run.sh <tree> --product approvals`. Raises on the
-- first failed check and prints `NOTICE:  PASS <check>` per check that holds.
-- One transaction, rolled back.
--
-- The probe's KERNEL row diffs only the frozen table block; these checks stand
-- over the rest of kernel §4 as it lands in this migration:
--   golden:*    the seal reproduces the kernel's golden vector
--               (packages/kernel-approvals/src/golden.testkit.ts GOLDEN_1/GOLDEN_2)
--   forged:*    seq / prev_hash / this_hash sent by the writer are discarded
--   chain:*     every subject's chain recomputes from its stored rows, with the
--               canonical form restated here independently of the trigger
--   append:*    UPDATE / DELETE / TRUNCATE refused to anon, authenticated AND
--               service_role (packet S2 ruling 1); INSERT stays open to
--               service_role (the reminder cron writes events)
--
-- service_role is given BYPASSRLS inside this transaction, as Supabase's is
-- (the probe's stub creates it without), so the append checks meet the real
-- role: one that sees every row and is stopped only by privileges.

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

-- Runs one statement as `role_name`: 'ok:<rows>' or 'err:<sqlstate>'.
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

-- --------------------------------------------------------------------------
-- golden vector — the kernel testkit's two events, byte for byte
-- --------------------------------------------------------------------------

insert into public.audit_events (
  tenant_id, subject_id, version_id, action, from_state, to_state, actor_kind,
  actor_id, actor_name, actor_email, actor_ip, actor_ua, reason, content_hash, meta
) values (
  '00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d001',
  '00000000-0000-4000-8000-00000000b001', 'return', 'open', 'pending', 'authenticated',
  '00000000-0000-4000-8000-00000000a001', 'admin@probe.invalid', 'admin@probe.invalid',
  '10.0.0.1', 'probe/1', 'awaiting debit note', null, '{"b":1,"aa":"x"}'
);
insert into public.audit_events (
  tenant_id, subject_id, version_id, action, from_state, to_state, actor_kind, actor_id, actor_name
) values (
  '00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d001',
  '00000000-0000-4000-8000-00000000b001', 'approve', 'pending', 'accepted', 'authenticated',
  '00000000-0000-4000-8000-00000000a001', 'admin@probe.invalid'
);
select pg_temp.check('golden:seq1',
  (select this_hash = '206c9fa58518de84e0deedecacee8acb4bd6afb3ca7eb393533f4d89a3084f21'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 1));
select pg_temp.check('golden:seq2',
  (select this_hash = '4fcb773b1ea443849534a200a6a20f9b287789ca377ead59d13d78b5d78667e1'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 2));

-- --------------------------------------------------------------------------
-- forged: a writer cannot choose its own place in the chain
-- --------------------------------------------------------------------------

insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_name, seq, prev_hash, this_hash)
values ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d001',
        'approvals.reminder', 'system', 'reminder engine', 99, 'forged', 'forged');
select pg_temp.check('forged:seq_reassigned',
  (select max(seq) = 3 from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001'));
select pg_temp.check('forged:prev_hash_relinked',
  (select prev_hash = '4fcb773b1ea443849534a200a6a20f9b287789ca377ead59d13d78b5d78667e1'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 3));
select pg_temp.check('forged:this_hash_recomputed',
  (select this_hash <> 'forged'
     from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001' and seq = 3));

-- --------------------------------------------------------------------------
-- append: the log cannot be rewritten or emptied by any API role
-- --------------------------------------------------------------------------

do $$
declare
  r   text;
  rl  text;
  op  text;
begin
  foreach rl in array array['anon', 'authenticated', 'service_role'] loop
    foreach op in array array['UPDATE', 'DELETE', 'TRUNCATE'] loop
      perform pg_temp.check(format('append:%s:no_%s_privilege', rl, lower(op)),
        not has_table_privilege(rl, 'public.audit_events', op));
    end loop;
  end loop;

  r := pg_temp.run_as('service_role',
         $s$update public.audit_events set reason = 'rewritten'
             where subject_id = '00000000-0000-4000-8000-00000000d001'$s$);
  perform pg_temp.check('append:service_role_update_refused', r = 'err:42501', r);
  r := pg_temp.run_as('service_role',
         $s$delete from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001'$s$);
  perform pg_temp.check('append:service_role_delete_refused', r = 'err:42501', r);
  r := pg_temp.run_as('service_role', 'truncate public.audit_events');
  perform pg_temp.check('append:service_role_truncate_refused', r = 'err:42501', r);

  r := pg_temp.run_as('service_role',
         $s$insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_name)
            values ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000d002',
                    'approvals.reminder', 'system', 'reminder engine')$s$);
  perform pg_temp.check('append:service_role_insert_allowed', r = 'ok:1', r);

  perform pg_temp.check('append:rows_intact',
    (select count(*) = 3 and bool_and(reason is distinct from 'rewritten')
       from public.audit_events where subject_id = '00000000-0000-4000-8000-00000000d001'));
end;
$$;

-- --------------------------------------------------------------------------
-- chain: interleaved writes across subjects, then recompute every chain
-- --------------------------------------------------------------------------

do $$
declare
  i int;
begin
  for i in 1..12 loop
    insert into public.audit_events (tenant_id, subject_id, version_id, action, actor_kind, actor_name, actor_email, reason, meta)
    values ('00000000-0000-4000-8000-00000000f001',
            ('00000000-0000-4000-8000-0000000c000' || (i % 3))::uuid,
            ('00000000-0000-4000-8000-0000000e000' || (i % 3))::uuid,
            case i % 4 when 0 then 'approve' when 1 then 'approvals.step_opened'
                       when 2 then 'approvals.notified' else 'delegate' end,
            'named_external', 'Person ' || i, 'p' || i || '@example.test',
            case when i % 5 = 0 then 'wave ' || i end,
            jsonb_build_object('channels', case when i % 2 = 0 then '["slack","email"]'::jsonb else '["slack"]'::jsonb end));
  end loop;
end;
$$;

do $$
declare
  e record;
  prev_subject uuid := null;
  expect_seq bigint;
  expect_prev text;
  recomputed text;
  n int := 0;
begin
  for e in select * from public.audit_events order by subject_id, seq loop
    if prev_subject is distinct from e.subject_id then
      expect_seq := 1;
      expect_prev := 'genesis';
      prev_subject := e.subject_id;
    end if;
    if e.seq <> expect_seq then
      raise exception 'FAIL chain:seq subject % seq % expected %', e.subject_id, e.seq, expect_seq;
    end if;
    if e.prev_hash <> expect_prev then
      raise exception 'FAIL chain:prev subject % seq %', e.subject_id, e.seq;
    end if;
    recomputed := encode(extensions.digest(
      coalesce(e.tenant_id::text, '') || '|' || coalesce(e.subject_id::text, '') || '|' ||
      coalesce(e.version_id::text, '') || '|' || e.seq::text || '|' || e.action || '|' ||
      coalesce(e.from_state, '') || '|' || coalesce(e.to_state, '') || '|' ||
      e.actor_kind || '|' || coalesce(e.actor_id::text, '') || '|' || e.actor_name || '|' ||
      coalesce(e.actor_email, '') || '|' || coalesce(e.actor_ip::text, '') || '|' ||
      coalesce(e.actor_ua, '') || '|' || coalesce(e.reason, '') || '|' ||
      coalesce(e.content_hash, '') || '|' || coalesce(e.meta::text, '{}') || '|' || e.prev_hash,
      'sha256'), 'hex');
    if recomputed <> e.this_hash then
      raise exception 'FAIL chain:hash subject % seq %', e.subject_id, e.seq;
    end if;
    expect_seq := expect_seq + 1;
    expect_prev := e.this_hash;
    n := n + 1;
  end loop;
  perform pg_temp.check(format('chain:recomputes_over_%s_events_%s_subjects', n,
                               (select count(distinct subject_id) from public.audit_events)),
                        n = 16);
end;
$$;

rollback;
