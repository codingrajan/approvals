-- @newideas/kernel-approvals audit_events v1
-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
--
-- The kernel's audit log, as SQL (docs/shared/kernel-approvals.md §4 — FROZEN).
-- Paste this file into your 0001 migration verbatim; never generate or edit it.
-- migration-probe's KERNEL assertion diffs the table block against the doc.
--
-- Sources, byte for byte (packages/kernel-approvals/src/store/sql.test.ts):
--   * `create table audit_events` … unique index: the frozen §4 block;
--   * `audit_events_seal()` + trigger: apps/ims-desk/supabase/migrations/0001_init.sql,
--     the seal the golden vector (src/golden.testkit.ts) was taken from.
--
-- Prerequisites the consumer's migration provides: pgcrypto in schema
-- `extensions` (`create extension if not exists pgcrypto with schema extensions;`
-- — Supabase's default) and `gen_random_uuid()` (Postgres 13+). The consumer adds
-- its own tenant index, RLS (enable + select-only policy for its tenancy model)
-- and grants; the kernel ships no policy because tenancy is the product's (§6).
--
-- Canonical form: the seal hashes the pipe-joined fields in the order below; the
-- core layer's `canonicalString` reproduces it, `/export`'s `verifyChain` checks it.

create table audit_events (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  subject_id    uuid not null,
  version_id    uuid,                    -- null for subject-level events (e.g. released flag)
  seq           bigint not null,         -- per-subject monotonic, assigned in trigger
  action        text not null,           -- 'submit' | 'approve' | 'reject' | 'return' | 'delegate' | 'deem' | 'release' | 'export' | product-namespaced extras
  from_state    text,
  to_state      text,
  actor_kind    text not null,           -- 'authenticated' | 'named_external' | 'system'
  actor_id      uuid,                    -- auth user id when authenticated
  actor_name    text not null,           -- snapshot at event time, never joined
  actor_email   text,
  actor_ip      inet,
  actor_ua      text,
  reason        text,                    -- required for reject/return (product validates)
  content_hash  text,                    -- sha256 of the version content being decided, when applicable
  meta          jsonb not null default '{}',
  prev_hash     text not null,           -- hash of previous event for this subject ('genesis' for seq 1)
  this_hash     text not null,           -- sha256(prev_hash || canonical_json(event fields))
  created_at    timestamptz not null default now()
);
create unique index on audit_events (subject_id, seq);

-- Append-only (§4): enforced by RLS (no update/delete policy) AND this REVOKE.
revoke update, delete on audit_events from public;

create function audit_events_seal() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  last_seq  bigint;
  last_hash text;
  canonical text;
begin
  select seq, this_hash into last_seq, last_hash
    from public.audit_events
   where subject_id = new.subject_id
   order by seq desc
   limit 1;

  new.seq := coalesce(last_seq, 0) + 1;
  new.prev_hash := coalesce(last_hash, 'genesis');

  canonical :=
    coalesce(new.tenant_id::text, '') || '|' ||
    coalesce(new.subject_id::text, '') || '|' ||
    coalesce(new.version_id::text, '') || '|' ||
    new.seq::text || '|' ||
    new.action || '|' ||
    coalesce(new.from_state, '') || '|' ||
    coalesce(new.to_state, '') || '|' ||
    new.actor_kind || '|' ||
    coalesce(new.actor_id::text, '') || '|' ||
    new.actor_name || '|' ||
    coalesce(new.actor_email, '') || '|' ||
    coalesce(new.actor_ip::text, '') || '|' ||
    coalesce(new.actor_ua, '') || '|' ||
    coalesce(new.reason, '') || '|' ||
    coalesce(new.content_hash, '') || '|' ||
    coalesce(new.meta::text, '{}') || '|' ||
    new.prev_hash;

  new.this_hash := encode(extensions.digest(canonical, 'sha256'), 'hex');
  new.created_at := now();

  return new;
end;
$$;

create trigger audit_events_seal_trigger
  before insert on audit_events
  for each row execute function audit_events_seal();
