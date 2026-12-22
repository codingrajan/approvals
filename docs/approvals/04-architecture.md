# Approvals — architecture (v1, Slack-first)

> **Read this first.** This is the working spec by [Rajan Agarwal](https://github.com/codingrajan), published so the code
> comments make sense. It describes the intended product, so parts of it were never built, including payments, backups
> and some tests. The [README](../../README.md) says what exists. Codes such as `D-028`, and files that are not in this
> repository, are explained in [REFERENCE-CODES.md](../REFERENCE-CODES.md).

Binding inputs: `01-prd.md` (+ round-2 amendments), `02-ux.md`, `03-design-system.md`, `docs/shared/kernel-approvals.md` (maximal chain consumer, §3), D-015/016/024/028. Mockups (incl. `04-email-action.html`) are the visual contract.

## 1. Context

**Actors:** workspace admins/ops leads (web admin, Google sign-in), requesters and approvers (Slack members; web-form requesters via email-verified links; email-fallback approvers via bound signed links).
**External systems:** Slack (Bolt app — unlisted install; scopes: `commands`, `chat:write`, `users:read` ONLY), Google OAuth (admin sign-in), LS/Paddle MoR (billing), Resend, Sentry.
**Kernel:** full `chain` policy (thresholds, sequential/parallel, delegates), reminder clocks, audit chain, CSV/PDF export. Approvals is the kernel's maximal consumer; manager-resolution happens **at request creation** (product code) producing a fully-named chain snapshot for the kernel — kernel semantics untouched (escalation boundary respected).

## 2. Containers

```
Next.js app (Vercel)                          Supabase
├── Web admin (auth'd: Google)                ├── Postgres + RLS (workspace tenancy)
├── Web form pages (/f/<template-token>)      ├── kernel tables VERBATIM (audit, clocks)
├── Email action pages (/a/<token>)           └── RPCs: submit, act, delegate, admin levers
├── Slack event/interactivity endpoints
│   (Bolt receiver as route handlers)         Slack workspace (installed app)
└── Cron: reminder engine (working-hours      Resend (fallback + notices) · Sentry
    aware), digests
```

Slack Bolt runs inside Next.js route handlers (HTTP receiver — no socket mode, no resident process; Vercel-compatible). Request modal, approver DMs with interactive buttons, App Home — all stateless handlers hitting the same RPCs as web.

## 3. Identity & channel model (the audit spine, D-024)

- **Every actor row carries a stable identifier:** Slack user id (`U…`) for Slack actions; verified email for email-link actions (token bound to recipient address; address + IP recorded); web-form submitters verify via magic link or the record is labelled `self-declared`.
- **Notifications are events:** every step-open/reminder writes an audit event naming the channel(s) actually used ("Slack + email"). The record must answer "I never received it."
- **Email action tokens:** single-use per step per approver, hashed at rest, expire with the step; the action page works without JS (form POST).
- **OOO delegation:** registered per approver (dates + delegate) in Settings; registration is an audited event visible on affected request records. Chain evaluation consults it at step-open — **and registration itself re-evaluates every step already open for that approver and re-routes it**, because the ordinary case is an absence registered while a request is already sitting on the approver's desk, not two days before it arrives (role 10). Push at registration, not only at step-open: the delegate is seated on the open step and notified on the channels that step's step-open used, and the re-route is its own audit event naming the registration that caused it. `reassign_step` stays the lever for everything a registration does not cover.

## 4. Data model (RLS by `workspace_id`; kernel tables verbatim)

```
workspaces(id, name, slack_team_id, base_currency, plan 'team'|'company', settings jsonb)
admins(user_id, workspace_id)                          -- Google-auth'd; Team plan: 1, Company: 3
people(id, workspace_id, slack_user_id, email, display_name, manager_person_id null)
                                                       -- the one-level manager map (D-024)
ooo_delegates(id, person_id, delegate_person_id, from_date, to_date, reason, created_by)
templates(id, workspace_id, name, state 'draft'|'published', version int,
          fields jsonb, routes jsonb, reminder_cadence jsonb, published_by, published_at)
template_versions(template_id, version, snapshot jsonb, published_by, published_at)
requests(id, workspace_id, template_id, template_version, ref 'APR-nnnn',
         requester_person_id, submitted_via 'slack'|'web-verified'|'web-selfdeclared',
         fields jsonb, amount numeric, currency, fx_rate numeric null, fx_date null,
         recurring bool, annualised numeric null,
         chain_snapshot jsonb,          -- fully-resolved named chain + manager-map-as-at stamp
         state, current_step int, po_ref text null, current_version_id)   -- D-031/D-041
step_notifications(id, request_id, version_id, step, person_id, channel 'slack'|'email',
                   slack_channel_id null, slack_message_ts null, sent_at)   -- what M2a's in-place rewrite targets
audit_events(...)  clocks(...)                          -- kernel schemas VERBATIM (frozen)
action_tokens(id, request_id, step, person_id, token_hash, used_at, expires_at)
request_versions(id, request_id, version int, supersedes_version_id null,       -- D-031 supersession (D-041)
                 fields jsonb, chain_snapshot jsonb, submitted_at, submitted_by, state)
                                                       -- a submitted version is immutable; decisions bind to it;
                                                       -- withdraw + resubmit = next row, supersedes_version_id set;
                                                       -- audit_events.version_id references it
action_intents(id, request_id, version_id, step, person_id, action, source 'slack'|'email',
               source_ref, received_at, applied_at null, error text null)      -- persist-before-ack (D-041)
step_actions: unique (request_id, version_id, step, person_id)                 -- the "idempotent action ids"
                                                       -- claim, enforced (D-041)
subscriptions(workspace_id, provider, ref, status, ...)
```

- **Publish validation (D-028 split):** static checks at publish (fallback-person seated on a requestable route; self-resolving manager entries; delegate-approver collisions); requester-is-approver enforced at submit (blocked with reason; admin reassign lever).
- **Reminder engine:** cron every 15 min; due = `step_opened_at + cadence`, deferred (never advanced) into working hours/weekdays per workspace TZ; max 2 then `stalled` flag + notices (D-016). An OOO re-route (§3) does not reopen the step, so it does not move the anchor — the cadence keeps running from the original `step_opened_at` (D-028) and the next reminder goes to the seat as it now stands. All firings are audit events.
- **Admin levers (RPCs, audited with actor+reason):** reassign_step, cancel_request, set_ooo_delegate, record_po_number. `set_ooo_delegate` is not a settings write alone: it registers the delegate **and** re-routes the principal's already-open steps in the same transaction (§3), so registration and re-route are one audited act, never a registration that quietly routed nothing.
- **Requester lever (D-031/D-041):** `withdraw_request` — own request, before any decision on the current version, audited; resubmission creates the next `request_versions` row with `supersedes_version_id` set.
- **Immutability:** a submitted version is immutable; withdraw + resubmit creates the next `request_versions` row with `supersedes_version_id` (D-031 supersession) — the timeline and the export show the chain, so "was this rejected and re-run until someone said yes?" is answerable from the record (D-041); template edits never touch in-flight chains (snapshot per version).

## 5. Core sequences

```
Submit (Slack): /approve → template picker → Block Kit modal → rpc submit_request:
   resolve manager map → chain_snapshot (+ map-as-at stamp) → FX snapshot if non-base →
   self-approval submit check → step 1 opened (events, channels) → approver DM + email
Act (Slack): button → signature-verified handler → insert action_intents (sync, inside the 3s window;
   a failed insert returns an error to the approver, never a false ack) → ack → waitUntil
   rpc apply_step_action (idempotent by the unique constraint; late taps get ephemeral
   "already decided by …") → message rewritten in place
Reconcile: the 15-min cron applies any action_intents with applied_at null older than 2 min;
   /api/health exposes the count (D-041)
Act (email): /a/<token> → bound-identity page → form POST → same RPC (records email+IP)
Stall path: reminders (rule above) → stalled → requester + admin notices → admin levers
Decide: final approval → PO/approval reference issued (labelled per D-028) → requester DM
Audit: workspace view + CSV (counts reconcile with events by construction) + PDF pack
   (Company plan; kernel export layer; scope line re supporting documents)
```

## 6. ADRs & risks

D-015 (no uploads; link field), D-016 (no auto-escalation), D-024 (manager target, levers, identity binding, currency), D-028 (validation split, reminder anchor, PO labelling). **Risks:** Slack request-signature and interactivity latency limits on Vercel (3s ack rule — persist-then-ack-then-async: the intent row is written before the ack so a killed `waitUntil` loses nothing and the cron reconciles it; spike in M1 session 1 — D-041); Google OAuth for admin sign-in is basic-profile only (no sensitive scopes — no CASA exposure; the Workspace-Marketplace path stays phase two per report OQ#6); Bolt-on-serverless cold starts vs Slack timeouts (measure in spike). Kernel escalation boundary: any need to alter chain semantics (not resolution) → ESCALATIONS class `kernel`.
