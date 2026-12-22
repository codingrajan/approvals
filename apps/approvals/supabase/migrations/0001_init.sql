-- SPDX-License-Identifier: Apache-2.0
-- Copyright 2026 Rajan Agarwal
-- Approvals — initial schema.
--
-- Binding sources:
--   docs/approvals/04-architecture.md §4     (table list, D-031/D-041 versions, intents, step_actions unique)
--   docs/shared/kernel-approvals.md §4, §5   (audit_events FROZEN, pasted from
--                                             packages/kernel-approvals/sql/audit_events.v1.sql; clocks)
--   docs/approvals/05-security-privacy.md §2 (auth_workspace_id helper, RLS read surface, RPC-only writes,
--                                             action_tokens service-role only)
--   docs/approvals/packets/S0.md rulings 4–5, docs/approvals/DECISIONS.md AP-D-005
--
-- Forward-only from first deploy: no Supabase project has applied this file
-- yet; once one has, every change is a new numbered file.
--
-- Scope: tables, RLS, grants, the tenancy helper and the kernel audit seal.
-- No write RPC exists yet (submit_request, apply_step_action, set_ooo_delegate,
-- … arrive with S3–S11), so `authenticated` gets SELECT on the admin read
-- surface and no write grant anywhere; `action_tokens` and `action_intents`
-- get nothing at all (service role only).
--
-- Tenancy is a storage property as well as a policy one: every tenant table
-- carries `workspace_id`, and every cross-row reference is a composite
-- foreign key on (id, workspace_id), so no row can name a person, template,
-- request or version belonging to another workspace — whoever writes it.

-- ============================================================================
-- 0. Extensions and default privileges
-- ============================================================================

-- pgcrypto lives in `extensions` on every Supabase project (both statements
-- are no-ops there); the audit seal names `extensions.digest` so its
-- search_path can be pinned empty.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions; -- digest() for the audit hash chain

-- Supabase's default privileges grant every new object in `public` to the API
-- roles; take them back before this file creates anything, so no later
-- migration's table arrives readable by accident.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- ============================================================================
-- 1. Tenancy (05 §2)
-- ============================================================================

create table workspaces (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  slack_team_id text not null unique,                    -- the install's team; RPCs derive tenancy from it
  base_currency text not null check (base_currency ~ '^[A-Z]{3}$'),
  plan          text not null default 'team' check (plan in ('team', 'company')),
  settings      jsonb not null default '{}'::jsonb,      -- timezone, working hours (reminder deferral)
  created_at    timestamptz not null default now()
);

-- Google-auth'd web admins. Team plan 1, Company 3 — enforced by the RPC that
-- adds one (S15), not here.
create table admins (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade
);

create index admins_workspace_id_idx on admins (workspace_id);

-- security definer helper: resolves the caller's workspace once, so every
-- policy below is a one-line equality. search_path pinned empty and every
-- reference qualified — an unpinned definer path would let a shadowing
-- `admins` defeat every policy at once.
create function auth_workspace_id() returns uuid
language sql security definer stable
set search_path = ''
as $$
  select workspace_id from public.admins where user_id = (select auth.uid())
$$;

-- ============================================================================
-- 2. Product tables (04 §4)
-- ============================================================================

-- The one-level manager map (D-024). A member whose manager is themselves is
-- storable on purpose: publish validation flags it (D-028), it is not refused.
create table people (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references workspaces (id) on delete cascade,
  slack_user_id     text,
  email             text,
  display_name      text not null,
  manager_person_id uuid,
  created_at        timestamptz not null default now(),
  unique (id, workspace_id),
  unique (workspace_id, slack_user_id),
  foreign key (manager_person_id, workspace_id) references people (id, workspace_id)
);

-- One person per address per workspace (add_person, S3); Slack-synced rows
-- may have no email (users:read does not grant it, 05 §3).
create unique index people_workspace_email_uidx on people (workspace_id, lower(email)) where email is not null;

create table ooo_delegates (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references workspaces (id) on delete cascade,
  person_id          uuid not null,
  delegate_person_id uuid not null,
  from_date          date not null,
  to_date            date not null,
  reason             text not null,
  created_by         uuid not null,                      -- admin auth user id
  created_at         timestamptz not null default now(),
  check (to_date >= from_date),
  check (delegate_person_id <> person_id),
  foreign key (person_id, workspace_id) references people (id, workspace_id) on delete cascade,
  foreign key (delegate_person_id, workspace_id) references people (id, workspace_id) on delete cascade
);

create index ooo_delegates_workspace_id_idx on ooo_delegates (workspace_id);

create table templates (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references workspaces (id) on delete cascade,
  name             text not null,
  state            text not null default 'draft' check (state in ('draft', 'published')),
  version          int not null default 0,
  fields           jsonb not null default '[]'::jsonb,
  routes           jsonb not null default '[]'::jsonb,
  reminder_cadence jsonb not null default '{}'::jsonb,
  published_by     uuid,
  published_at     timestamptz,
  created_at       timestamptz not null default now(),
  unique (id, workspace_id)
);

create index templates_workspace_id_idx on templates (workspace_id);

-- A published version is a snapshot; in-flight requests bind to it, so a
-- template edit never touches them (04 §4 "Immutability").
create table template_versions (
  workspace_id uuid not null,
  template_id  uuid not null,
  version      int not null check (version >= 1),
  snapshot     jsonb not null,
  published_by uuid,
  published_at timestamptz not null default now(),
  primary key (template_id, version),
  foreign key (template_id, workspace_id) references templates (id, workspace_id) on delete cascade
);

create index template_versions_workspace_id_idx on template_versions (workspace_id);

create table requests (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references workspaces (id) on delete cascade,
  template_id         uuid not null,
  template_version    int not null,
  ref                 text not null check (ref ~ '^APR-[0-9]{4,}$'),
  requester_person_id uuid not null,
  submitted_via       text not null check (submitted_via in ('slack', 'web-verified', 'web-selfdeclared')),
  fields              jsonb not null,
  amount              numeric,
  currency            text check (currency ~ '^[A-Z]{3}$'),
  fx_rate             numeric check (fx_rate > 0),        -- frozen at submission for non-base amounts (D-024)
  fx_date             date,
  recurring           boolean not null default false,
  annualised          numeric,
  chain_snapshot      jsonb not null,                     -- resolved named chain + manager-map-as-at stamp
  state               text not null,                      -- kernel machine owns legality (kernel §3)
  current_step        int,
  po_ref              text,
  current_version_id  uuid,
  created_at          timestamptz not null default now(),
  unique (id, workspace_id),
  unique (workspace_id, ref),
  check ((fx_rate is null) = (fx_date is null)),
  check (recurring or annualised is null),
  foreign key (template_id, workspace_id) references templates (id, workspace_id),
  foreign key (template_id, template_version) references template_versions (template_id, version),
  foreign key (requester_person_id, workspace_id) references people (id, workspace_id)
);

-- D-031/D-041: a submitted version is immutable; withdraw + resubmit is the
-- next row with supersedes_version_id set; decisions bind to a version.
create table request_versions (
  id                    uuid primary key default gen_random_uuid(),
  workspace_id          uuid not null,
  request_id            uuid not null,
  version               int not null check (version >= 1),
  supersedes_version_id uuid,
  fields                jsonb not null,
  chain_snapshot        jsonb not null,
  submitted_at          timestamptz not null default now(),
  submitted_by          uuid not null,                    -- people.id of the requester
  state                 text not null,
  unique (request_id, version),
  unique (id, request_id),
  unique (id, request_id, workspace_id),
  foreign key (request_id, workspace_id) references requests (id, workspace_id) on delete cascade,
  foreign key (supersedes_version_id, request_id) references request_versions (id, request_id),
  foreign key (submitted_by, workspace_id) references people (id, workspace_id)
);

create index request_versions_workspace_id_idx on request_versions (workspace_id);

-- The current version must be one of this request's own versions.
alter table requests
  add foreign key (current_version_id, id) references request_versions (id, request_id);

create index requests_workspace_id_idx on requests (workspace_id);

-- What M2a's in-place rewrite targets, and the record's answer to "I never
-- received it" (04 §3).
create table step_notifications (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null,
  request_id       uuid not null,
  version_id       uuid not null,
  step             int not null,
  person_id        uuid not null,
  channel          text not null check (channel in ('slack', 'email')),
  slack_channel_id text,
  slack_message_ts text,
  sent_at          timestamptz not null default now(),
  check (channel = 'slack' or (slack_channel_id is null and slack_message_ts is null)),
  foreign key (version_id, request_id, workspace_id)
    references request_versions (id, request_id, workspace_id) on delete cascade,
  foreign key (person_id, workspace_id) references people (id, workspace_id)
);

create index step_notifications_workspace_id_idx on step_notifications (workspace_id);

-- Persist-before-ack (D-041): written inside Slack's 3s window before the
-- ack; applied_at null + older than 2 min is what the reconcile cron drains.
create table action_intents (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  request_id   uuid not null,
  version_id   uuid not null,
  step         int not null,
  person_id    uuid not null,
  action       text not null,
  source       text not null check (source in ('slack', 'email')),
  source_ref   text,
  received_at  timestamptz not null default now(),
  applied_at   timestamptz,
  error        text,
  foreign key (version_id, request_id, workspace_id)
    references request_versions (id, request_id, workspace_id) on delete cascade,
  foreign key (person_id, workspace_id) references people (id, workspace_id)
);

create index action_intents_unapplied_idx on action_intents (received_at) where applied_at is null;

-- The "idempotent action ids" claim, enforced (D-041): one action per seat
-- per step per version; a late tap meets the unique constraint.
create table step_actions (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  request_id   uuid not null,
  version_id   uuid not null,
  step         int not null,
  person_id    uuid not null,
  action       text not null,
  comment      text,
  intent_id    uuid references action_intents (id),
  acted_at     timestamptz not null default now(),
  constraint step_actions_once unique (request_id, version_id, step, person_id),
  check (action <> 'reject' or nullif(btrim(comment), '') is not null), -- F4: reject needs a comment
  foreign key (version_id, request_id, workspace_id)
    references request_versions (id, request_id, workspace_id) on delete cascade,
  foreign key (person_id, workspace_id) references people (id, workspace_id)
);

create index step_actions_workspace_id_idx on step_actions (workspace_id);

-- Email-action tokens (05 §1): hashed at rest, single-use, expire with the
-- step. Service role only — no policy, no grant.
create table action_tokens (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  request_id   uuid not null,
  step         int not null,
  person_id    uuid not null,
  token_hash   text not null unique,
  used_at      timestamptz,
  expires_at   timestamptz not null,
  foreign key (request_id, workspace_id) references requests (id, workspace_id) on delete cascade,
  foreign key (person_id, workspace_id) references people (id, workspace_id)
);

create table subscriptions (
  workspace_id       uuid primary key references workspaces (id) on delete cascade,
  provider           text not null check (provider in ('lemonsqueezy', 'paddle')),
  ref                text not null,
  status             text not null,
  current_period_end timestamptz,
  updated_at         timestamptz not null default now()
);

-- ============================================================================
-- 3. Kernel tables — audit_events (frozen, pasted verbatim from
--    packages/kernel-approvals/sql/audit_events.v1.sql) and clocks (§5)
-- ============================================================================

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

-- Product additions outside the frozen block: the tenant index (kernel §6
-- leaves tenancy to the product).
create index audit_events_tenant_id_idx on audit_events (tenant_id);

-- Append-only for every API role, service_role included (S2, ims-desk 0002's
-- fix): the REVOKE above is FROM PUBLIC, but Supabase's shipped default
-- privileges grant ALL on new tables to service_role directly — and
-- service_role bypasses RLS — so the Slack/email handlers and the cron (05 §7)
-- could otherwise rewrite or empty the log. INSERT stays open to it: the
-- reminder cron writes notification events.
revoke update, delete, truncate on audit_events from anon, authenticated, service_role;

-- clocks: the kernel §5 shape, as ims-desk carries it, keyed to workspaces.
create table clocks (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references workspaces (id) on delete cascade,
  subject_id uuid not null,
  kind       text not null check (kind in ('reminder', 'deemed')),
  fire_at    timestamptz not null,
  fired_at   timestamptz,
  recurrence text,
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index clocks_tenant_id_idx on clocks (tenant_id);
create index clocks_fire_at_idx on clocks (fire_at) where fired_at is null;

-- ============================================================================
-- 4. Row-level security (05 §2 — the web admin's read surface)
-- ============================================================================

alter table workspaces         enable row level security;
alter table admins             enable row level security;
alter table people             enable row level security;
alter table ooo_delegates      enable row level security;
alter table templates          enable row level security;
alter table template_versions  enable row level security;
alter table requests           enable row level security;
alter table request_versions   enable row level security;
alter table step_notifications enable row level security;
alter table step_actions       enable row level security;
alter table action_intents     enable row level security; -- no policy at all: service role only
alter table action_tokens      enable row level security; -- no policy at all: service role only (05 §2)
alter table audit_events       enable row level security;
alter table clocks             enable row level security;
alter table subscriptions      enable row level security;

create policy workspaces_select on workspaces
  for select using (id = auth_workspace_id());
create policy admins_select on admins
  for select using (workspace_id = auth_workspace_id());
create policy people_select on people
  for select using (workspace_id = auth_workspace_id());
create policy ooo_delegates_select on ooo_delegates
  for select using (workspace_id = auth_workspace_id());
create policy templates_select on templates
  for select using (workspace_id = auth_workspace_id());
create policy template_versions_select on template_versions
  for select using (workspace_id = auth_workspace_id());
create policy requests_select on requests
  for select using (workspace_id = auth_workspace_id());
create policy request_versions_select on request_versions
  for select using (workspace_id = auth_workspace_id());
create policy step_notifications_select on step_notifications
  for select using (workspace_id = auth_workspace_id());
create policy step_actions_select on step_actions
  for select using (workspace_id = auth_workspace_id());
create policy audit_events_select on audit_events
  for select using (tenant_id = auth_workspace_id());
create policy clocks_select on clocks
  for select using (tenant_id = auth_workspace_id());
create policy subscriptions_select on subscriptions
  for select using (workspace_id = auth_workspace_id());

-- ============================================================================
-- 5. Grants — revoke first, then grant exactly the read surface
-- ============================================================================

revoke all on all tables in schema public from anon, authenticated;

grant usage on schema public to anon, authenticated;

grant select on workspaces, admins, people, ooo_delegates, templates, template_versions,
  requests, request_versions, step_notifications, step_actions, audit_events, clocks,
  subscriptions
  to authenticated;

-- No insert/update/delete to authenticated on any table: every write is a
-- security-definer RPC (05 §2) that re-derives tenancy from the verified
-- caller, added with its own execute grant by the session that builds it.
-- action_intents and action_tokens: no grant at all.

-- ============================================================================
-- 6. Settings RPCs — people, manager map, OOO registry (S3; packets/S3.md)
--
-- Every write is a kernel audit event on the workspace's settings chain
-- (AP-D-009: tenant_id = subject_id = workspace_id, version_id null), so the
-- map's history is one hash-linked sequence ("manager map as at seq n").
-- Admin RPCs take tenancy from auth_workspace_id(), never from an argument
-- (05 §2); a person or registration outside the caller's workspace is
-- reported as not found (P0002), the same answer as one that does not exist.
-- ============================================================================

-- Writes one audit event on `subject`'s chain in workspace `ws`, with the
-- caller as actor: the signed-in admin, or `system` when there is no JWT (the
-- service-role Slack sync). Not callable by any API role: only the definer
-- functions below reach it, running as their owner.
create function subject_event(ws uuid, subject uuid, act text, why text, detail jsonb) returns void
language plpgsql
set search_path = ''
as $$
declare
  caller       uuid := auth.uid();
  caller_email text;
begin
  if caller is null then
    insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_name, reason, meta)
    values (ws, subject, act, 'system', 'approvals (slack sync)', why, detail);
  else
    select u.email into caller_email from auth.users u where u.id = caller;
    insert into public.audit_events (tenant_id, subject_id, action, actor_kind, actor_id, actor_name,
                                     actor_email, reason, meta)
    values (ws, subject, act, 'authenticated', caller, coalesce(caller_email, caller::text),
            caller_email, why, detail);
  end if;
end;
$$;

-- The settings chain is the workspace's own (AP-D-009).
create function settings_event(ws uuid, act text, why text, detail jsonb) returns void
language sql
set search_path = ''
as $$
  select public.subject_event(ws, ws, act, why, detail)
$$;

-- A member who is not in Slack (an email-fallback approver).
create function add_person(p_display_name text, p_email text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  ws     uuid := public.auth_workspace_id();
  new_id uuid;
begin
  if ws is null then
    raise exception 'add_person: caller administers no workspace' using errcode = '42501';
  end if;
  if p_display_name is null or btrim(p_display_name) = '' then
    raise exception 'add_person: a name is required' using errcode = '22023';
  end if;
  if p_email is null or btrim(p_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'add_person: an email address is required' using errcode = '22023';
  end if;

  insert into public.people (workspace_id, email, display_name)
  values (ws, btrim(p_email), btrim(p_display_name))
  returning id into new_id;

  perform public.settings_event(ws, 'approvals.person_added', null,
    jsonb_build_object('person_id', new_id, 'display_name', btrim(p_display_name), 'email', btrim(p_email)));
  return new_id;
end;
$$;

-- The one-level manager map (PRD F2). Null clears; a self edge is stored —
-- publish validation flags it and submit blocks it (D-028), this does not.
create function set_manager(p_person_id uuid, p_manager_person_id uuid, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ws   uuid := public.auth_workspace_id();
  prev uuid;
begin
  if ws is null then
    raise exception 'set_manager: caller administers no workspace' using errcode = '42501';
  end if;
  select p.manager_person_id into prev
    from public.people p where p.id = p_person_id and p.workspace_id = ws
     for update;
  if not found then
    raise exception 'set_manager: no such person in this workspace' using errcode = 'P0002';
  end if;
  if p_manager_person_id is not null and not exists (
       select 1 from public.people m where m.id = p_manager_person_id and m.workspace_id = ws) then
    raise exception 'set_manager: no such manager in this workspace' using errcode = 'P0002';
  end if;

  update public.people set manager_person_id = p_manager_person_id where id = p_person_id;

  perform public.settings_event(ws, 'approvals.manager_set', nullif(btrim(p_reason), ''),
    jsonb_build_object('person_id', p_person_id, 'from', prev, 'to', p_manager_person_id));
end;
$$;

-- OOO registry (04 §3). Dates inclusive. Refused: an overlapping registration
-- for the same person; a delegate who is away on an overlapping day; a person
-- who is covering for someone on an overlapping day — one hop only (AP-D-009).
-- S11 adds, in this same function and transaction, the re-route of the
-- person's already-open steps (04 §3/§4); who may then act is AP-E-001.
create function set_ooo_delegate(p_person_id uuid, p_delegate_person_id uuid,
                                 p_from_date date, p_to_date date, p_reason text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  ws     uuid := public.auth_workspace_id();
  span   daterange;
  new_id uuid;
begin
  if ws is null then
    raise exception 'set_ooo_delegate: caller administers no workspace' using errcode = '42501';
  end if;
  if not exists (select 1 from public.people p where p.id = p_person_id and p.workspace_id = ws)
     or not exists (select 1 from public.people d where d.id = p_delegate_person_id and d.workspace_id = ws) then
    raise exception 'set_ooo_delegate: no such person in this workspace' using errcode = 'P0002';
  end if;
  if p_from_date is null or p_to_date is null or p_to_date < p_from_date then
    raise exception 'set_ooo_delegate: from_date must be on or before to_date' using errcode = '22023';
  end if;
  if p_delegate_person_id = p_person_id then
    raise exception 'set_ooo_delegate: a person cannot cover for themselves' using errcode = '22023';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'set_ooo_delegate: a reason is required' using errcode = '22023';
  end if;

  -- Serialise registry writes per workspace: the checks below read rows the
  -- concurrent registration would write.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(ws::text, 0));
  span := daterange(p_from_date, p_to_date, '[]');

  if exists (select 1 from public.ooo_delegates o
              where o.workspace_id = ws and o.person_id = p_person_id
                and daterange(o.from_date, o.to_date, '[]') && span) then
    raise exception 'set_ooo_delegate: this person already has a registration on those days'
      using errcode = '23P01';
  end if;
  if exists (select 1 from public.ooo_delegates o
              where o.workspace_id = ws and o.person_id = p_delegate_person_id
                and daterange(o.from_date, o.to_date, '[]') && span) then
    raise exception 'set_ooo_delegate: the delegate is away on some of those days' using errcode = '23P01';
  end if;
  if exists (select 1 from public.ooo_delegates o
              where o.workspace_id = ws and o.delegate_person_id = p_person_id
                and daterange(o.from_date, o.to_date, '[]') && span) then
    raise exception 'set_ooo_delegate: this person is covering for someone on some of those days'
      using errcode = '23P01';
  end if;

  insert into public.ooo_delegates (workspace_id, person_id, delegate_person_id, from_date, to_date, reason, created_by)
  values (ws, p_person_id, p_delegate_person_id, p_from_date, p_to_date, btrim(p_reason), auth.uid())
  returning id into new_id;

  perform public.settings_event(ws, 'approvals.ooo_registered', btrim(p_reason),
    jsonb_build_object('registration_id', new_id, 'person_id', p_person_id,
                       'delegate_person_id', p_delegate_person_id,
                       'from_date', p_from_date, 'to_date', p_to_date));
  return new_id;
end;
$$;

create function remove_ooo_delegate(p_id uuid, p_reason text) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ws  uuid := public.auth_workspace_id();
  gone public.ooo_delegates%rowtype;
begin
  if ws is null then
    raise exception 'remove_ooo_delegate: caller administers no workspace' using errcode = '42501';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'remove_ooo_delegate: a reason is required' using errcode = '22023';
  end if;
  delete from public.ooo_delegates o where o.id = p_id and o.workspace_id = ws returning o.* into gone;
  if not found then
    raise exception 'remove_ooo_delegate: no such registration in this workspace' using errcode = 'P0002';
  end if;

  perform public.settings_event(ws, 'approvals.ooo_removed', btrim(p_reason),
    jsonb_build_object('registration_id', gone.id, 'person_id', gone.person_id,
                       'delegate_person_id', gone.delegate_person_id,
                       'from_date', gone.from_date, 'to_date', gone.to_date));
end;
$$;

-- Slack member sync (05 §3: lookup by id, the caller already holds the id and
-- the users.info answer). Service role only; tenancy from the signature-
-- checked payload's team id (05 §2), never from a workspace argument.
create function sync_slack_person(p_slack_team_id text, p_slack_user_id text, p_display_name text) returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  ws   uuid;
  pid  uuid;
  prev text;
begin
  select w.id into ws from public.workspaces w where w.slack_team_id = p_slack_team_id;
  if ws is null then
    raise exception 'sync_slack_person: no workspace for this Slack team' using errcode = 'P0002';
  end if;
  if p_slack_user_id is null or p_slack_user_id !~ '^[UW][A-Z0-9]{2,}$' then
    raise exception 'sync_slack_person: not a Slack user id' using errcode = '22023';
  end if;
  if p_display_name is null or btrim(p_display_name) = '' then
    raise exception 'sync_slack_person: a display name is required' using errcode = '22023';
  end if;

  insert into public.people (workspace_id, slack_user_id, display_name)
  values (ws, p_slack_user_id, btrim(p_display_name))
  on conflict (workspace_id, slack_user_id) do nothing
  returning id into pid;
  if pid is not null then
    perform public.settings_event(ws, 'approvals.person_synced', null,
      jsonb_build_object('person_id', pid, 'slack_user_id', p_slack_user_id,
                         'from', null, 'to', btrim(p_display_name)));
    return pid;
  end if;

  select p.id, p.display_name into pid, prev
    from public.people p where p.workspace_id = ws and p.slack_user_id = p_slack_user_id
     for update;
  if prev is distinct from btrim(p_display_name) then
    update public.people set display_name = btrim(p_display_name) where id = pid;
    perform public.settings_event(ws, 'approvals.person_synced', null,
      jsonb_build_object('person_id', pid, 'slack_user_id', p_slack_user_id,
                         'from', prev, 'to', btrim(p_display_name)));
  end if;
  return pid;
end;
$$;

revoke all on function subject_event(uuid, uuid, text, text, jsonb), settings_event(uuid, text, text, jsonb),
  add_person(text, text), set_manager(uuid, uuid, text),
  set_ooo_delegate(uuid, uuid, date, date, text), remove_ooo_delegate(uuid, text),
  sync_slack_person(text, text, text)
  from public, anon, authenticated, service_role;

grant execute on function add_person(text, text), set_manager(uuid, uuid, text),
  set_ooo_delegate(uuid, uuid, date, date, text), remove_ooo_delegate(uuid, text)
  to authenticated;

grant execute on function sync_slack_person(text, text, text) to service_role;

-- ============================================================================
-- 7. Templates — draft / publish / immutable versions (S4; packets/S4.md)
--
-- The `templates` row is the working draft; `template_versions` holds what was
-- published, and requests bind to (template_id, version) — so a draft edit or
-- a later publish never reaches an in-flight request (04 §4, 02 §7). Create
-- and publish are audit events on the template's own chain; draft saves are
-- not (AP-D-011).
-- ============================================================================

create function create_template(p_name text, p_fields jsonb, p_routes jsonb, p_reminder_cadence jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  ws     uuid := public.auth_workspace_id();
  new_id uuid;
begin
  if ws is null then
    raise exception 'create_template: caller administers no workspace' using errcode = '42501';
  end if;
  if p_name is null or btrim(p_name) = '' then
    raise exception 'create_template: a name is required' using errcode = '22023';
  end if;
  if jsonb_typeof(p_fields) is distinct from 'array' or jsonb_typeof(p_routes) is distinct from 'array'
     or jsonb_typeof(p_reminder_cadence) is distinct from 'object' then
    raise exception 'create_template: fields and routes are arrays, reminder_cadence an object'
      using errcode = '22023';
  end if;

  insert into public.templates (workspace_id, name, fields, routes, reminder_cadence)
  values (ws, btrim(p_name), p_fields, p_routes, p_reminder_cadence)
  returning id into new_id;

  perform public.subject_event(ws, new_id, 'approvals.template_created', null,
    jsonb_build_object('name', btrim(p_name)));
  return new_id;
end;
$$;

create function save_template_draft(p_template_id uuid, p_name text, p_fields jsonb, p_routes jsonb,
                                    p_reminder_cadence jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  ws uuid := public.auth_workspace_id();
begin
  if ws is null then
    raise exception 'save_template_draft: caller administers no workspace' using errcode = '42501';
  end if;
  if not exists (select 1 from public.templates t where t.id = p_template_id and t.workspace_id = ws) then
    raise exception 'save_template_draft: no such template in this workspace' using errcode = 'P0002';
  end if;
  if p_name is null or btrim(p_name) = '' then
    raise exception 'save_template_draft: a name is required' using errcode = '22023';
  end if;
  if jsonb_typeof(p_fields) is distinct from 'array' or jsonb_typeof(p_routes) is distinct from 'array'
     or jsonb_typeof(p_reminder_cadence) is distinct from 'object' then
    raise exception 'save_template_draft: fields and routes are arrays, reminder_cadence an object'
      using errcode = '22023';
  end if;

  update public.templates
     set name = btrim(p_name), fields = p_fields, routes = p_routes, reminder_cadence = p_reminder_cadence
   where id = p_template_id;
end;
$$;

-- Publish: refuse what the renderers and the chain compiler cannot use (the
-- structural half of validation, AP-D-011; the rest is validateFields and
-- validateRoutes in the server action), then snapshot the draft as the next
-- version.
create function publish_template(p_template_id uuid) returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  ws   uuid := public.auth_workspace_id();
  d    public.templates%rowtype;
  new_version int;
begin
  if ws is null then
    raise exception 'publish_template: caller administers no workspace' using errcode = '42501';
  end if;
  select * into d from public.templates t where t.id = p_template_id and t.workspace_id = ws for update;
  if not found then
    raise exception 'publish_template: no such template in this workspace' using errcode = 'P0002';
  end if;

  if jsonb_typeof(d.fields) is distinct from 'array' or jsonb_array_length(d.fields) = 0
     or exists (
       select 1 from jsonb_array_elements(d.fields) x
        where jsonb_typeof(x) <> 'object'
           or coalesce(x ->> 'type', '') not in ('short_text', 'long_text', 'amount', 'select', 'date', 'link')
           or coalesce(x ->> 'key', '') !~ '^[a-z][a-z0-9_]{0,39}$'
           or btrim(coalesce(x ->> 'label', '')) = '')
     or (select count(distinct x ->> 'key') from jsonb_array_elements(d.fields) x)
          <> jsonb_array_length(d.fields) then
    raise exception 'publish_template: every field needs a known type, a unique key and a label'
      using errcode = '22023';
  end if;

  -- Routes (S5): the structure the compiler needs, and — since routes are
  -- jsonb, with no foreign key behind them — every seat and delegate a person
  -- of THIS workspace. Compared as text, so a malformed id is refused, not a
  -- cast error. The D-028 checks are validateRoutes in the server action.
  if jsonb_typeof(d.routes) is distinct from 'array' or jsonb_array_length(d.routes) = 0
     or exists (
       select 1 from jsonb_array_elements(d.routes) band
        where jsonb_typeof(band) <> 'object'
           or jsonb_typeof(band -> 'steps') is distinct from 'array'
           or jsonb_array_length(band -> 'steps') = 0)
     or exists (
       select 1
         from jsonb_array_elements(d.routes) band,
              jsonb_array_elements(band -> 'steps') step
        where jsonb_typeof(step) <> 'object'
           or jsonb_typeof(step -> 'seats') is distinct from 'array'
           or jsonb_array_length(step -> 'seats') = 0)
     or exists (
       select 1
         from jsonb_array_elements(d.routes) band,
              jsonb_array_elements(band -> 'steps') step,
              jsonb_array_elements(step -> 'seats') seat
        where coalesce(seat #>> '{target,kind}', '') not in ('person', 'requester_manager')
           or (seat #>> '{target,kind}' = 'person' and not exists (
                 select 1 from public.people p
                  where p.workspace_id = ws and p.id::text = seat #>> '{target,person_id}'))
           or (seat ? 'delegate_person_id' and not exists (
                 select 1 from public.people p
                  where p.workspace_id = ws and p.id::text = seat ->> 'delegate_person_id'))) then
    raise exception 'publish_template: every band needs a step, every step a seat, every seat a person of this workspace or the requester''s manager'
      using errcode = '22023';
  end if;

  new_version := d.version + 1;
  insert into public.template_versions (workspace_id, template_id, version, snapshot, published_by, published_at)
  values (ws, d.id, new_version,
          jsonb_build_object('name', d.name, 'fields', d.fields, 'routes', d.routes,
                             'reminder_cadence', d.reminder_cadence),
          auth.uid(), now());
  update public.templates
     set state = 'published', version = new_version, published_by = auth.uid(), published_at = now()
   where id = d.id;

  perform public.subject_event(ws, d.id, 'approvals.template_published', null,
    jsonb_build_object('version', new_version, 'name', d.name));
  return new_version;
end;
$$;

-- A published version is immutable for every API role, service_role included
-- (Supabase's default privileges would otherwise leave it writable — S2).
revoke update, delete, truncate on template_versions from anon, authenticated, service_role;

revoke all on function create_template(text, jsonb, jsonb, jsonb),
  save_template_draft(uuid, text, jsonb, jsonb, jsonb), publish_template(uuid)
  from public, anon, authenticated, service_role;

grant execute on function create_template(text, jsonb, jsonb, jsonb),
  save_template_draft(uuid, text, jsonb, jsonb, jsonb), publish_template(uuid)
  to authenticated;
