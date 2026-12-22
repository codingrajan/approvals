# Approvals — security & privacy (v1)

> **Read this first.** This is the working spec by [Rajan Agarwal](https://github.com/codingrajan), published so the code
> comments make sense. It describes the intended product, so parts of it were never built, including payments, backups
> and some tests. The [README](../../README.md) says what exists. Codes such as `D-028`, and files that are not in this
> repository, are explained in [REFERENCE-CODES.md](../REFERENCE-CODES.md).

Binding inputs: `04-architecture.md` §3 (identity & channel model — restated here, not re-derived), §4 (data model), `01-prd.md` (+ round-2 amendments), `docs/shared/kernel-approvals.md` §4 (audit integrity, frozen), `docs/shared/stack.md`, `docs/shared/payments-and-mor.md`.

## 1. Auth model

- **Admins (web):** Supabase Auth, Google OAuth, **basic-profile scope only** (email + name — no Sheets/Drive/Gmail scope, ever, in this doc's lifetime). This is a **deliberate boundary, not an oversight**: sensitive/restricted scopes trigger Google's OAuth verification and, above a threshold, CASA assessment — cost and timeline both unresolved per the report (OQ#6). Approvals stays off that path entirely by staying Slack-first; the Workspace Marketplace channel is phase two, contingent on OQ#6 resolving, and is not a v1 target to hedge against.
- **Slack (requesters, approvers):** Bolt app, unlisted install. Every inbound call — slash command, interactivity payload, event — is verified against `X-Slack-Signature` + `X-Slack-Request-Timestamp` before any handler code runs; the bot token (`xoxb-…`) is server-only, never referenced in any client-bundled path. No socket mode, no long-lived connection to babysit.
- **Email-action tokens** (04 §3): one row per (request, step, approver) in `action_tokens`; hashed at rest (never store the raw token); bound to the recipient's verified email address; single-use (`used_at` set on first successful action, checked before, not after, the state-changing RPC runs); expire with the step (no step-open, no valid token — a stalled step's old tokens are dead, not just unused). **Mailbox control at action time (D-041):** the link alone proves delivery, not the actor, so the action page sends a fresh single-use 6-digit code to the same address when the form is submitted and completes only on that code (10-minute expiry) — the second round trip a forwarded link cannot pass. The record prints `Identity: verified (Slack)` for Slack actions, `verified (email · code)` for these, and `self-declared` for unverified web-form submitters — never a bare `verified` for the weakest-controlled path.
- **Web-form requesters:** verified via magic-link email confirmation before submission is accepted, or the record carries an explicit `self-declared` identity label if verification is skipped — never a silent "trust the form field."

## 2. Tenancy + RLS proofs

Same `security definer` helper pattern as the rest of the suite (the kernel `store` layer's RLS contract, kernel §6), keyed on `workspace_id` instead of `firm_id`:

```sql
create function auth_workspace_id() returns uuid
language sql security definer stable as $$
  select workspace_id from admins where user_id = auth.uid()
$$;
```

RLS covers the **web admin's read surface** (requests, audit, templates, settings) by `workspace_id = auth_workspace_id()`. It is not the only boundary: Slack and email-action paths are not Supabase-authenticated sessions, so **all state-changing work runs through security-definer RPCs** (`submit_request`, `apply_step_action`, `delegate`, `reassign_step`, `cancel_request`, `set_ooo_delegate`, `record_po_number`) that re-derive tenancy and identity from the verified caller (signature-checked Slack payload → `slack_team_id` → `workspace_id`; token row → `request_id` → `workspace_id`) inside the function body, not from a client-supplied `workspace_id`.

`action_tokens` carries no client select policy at all — it is service-role-only; the email action page never returns the row, only the RPC's success/failure.

**Written test contract (M2 exit requires this green):**
1. **RLS suite** — two workspaces, one row per table per workspace; authenticated as workspace A's admin, `select *` returns only A's rows, for every table in 04 §4 (`workspaces`, `admins`, `people`, `ooo_delegates`, `templates`, `requests`, `audit_events`, `subscriptions`).
2. **Token suite** (`action_tokens`, RPC-level, not row-level): (a) **cross-request rejection** — a valid token minted for request A/step 2 rejected against request B's action endpoint; (b) **reuse rejection** — second POST with an already-`used_at` token rejected, first action's outcome unchanged; (c) **expiry** — token past `expires_at` rejected even if never used.

Files: `apps/approvals/tests/rls/*.test.ts`, `apps/approvals/tests/tokens/*.test.ts`, run against local `supabase start` in CI.

## 3. Slack scope minimalism (role-6 KRA)

Three scopes, each justified, nothing else:

| Scope | Why | Explicitly NOT requested |
|---|---|---|
| `commands` | `/approve` slash-command entry point | — |
| `chat:write` | post approver DMs, rewrite the message in place on decision, post requester status updates | `channels:history`, `im:history` — the app never reads a channel or DM it didn't post itself |
| `users:read` | resolve a Slack user id to display name for the `people` map | `users:read.email` beyond what OAuth already grants; no scraping the workspace directory beyond a lookup-by-id |

No `files:read`/`files:write` at all — D-015 already excludes uploads product-side; the Slack scope grant matches that exclusion rather than leaving an unused door open.

Members enter the people map only by using the app or by an admin's pick in Slack; the app calls no method that lists workspace members. (AP-E-003 ruling, 2026-09-27.)

## 4. Data classification

- **Request contents** (`requests.fields`, `amount`, `currency`, vendor/cost-centre/GL fields on the spend template): internal business data, and in the amount/vendor combination, **potentially sensitive spend data** — a competitor or disgruntled employee with read access could infer vendor relationships and budget lines. RLS + RPC tenancy checks (§2) are the control; there is no cross-workspace read path.
- **`people`** (names, emails, `slack_user_id`, `manager_person_id`): **org-structure PII** — the manager map is a org chart fragment, not just a contact list. Writes are admin-only and audited (§7); the map is scoped to one level deep by design (PRD F2), which also bounds how much org structure any single table exposes.
- **DPDP + GDPR-lite posture:** the workspace is the data fiduciary/controller for its own people and request data; Approvals is the processor, same framing as `ims-desk` (05 §4) — process only for routing/approval/audit, no secondary use, delete on the workspace's instruction. Unlike ims-desk, **the buyer is not assumed India-only** (20–200-person orgs on Slack, no geography stated in the brief), so the posture must not lean on an India-only DPDP argument alone: data minimisation, a deletion right honoured on request, and breach notification (§4-equivalent commitments, stated as our own operational target rather than a claim of GDPR certification) apply regardless of where a given workspace's admin sits.

## 5. Retention

- **Workspace life + 90-day post-cancellation export window**, then hard delete — same shape as ims-desk, with one difference stated plainly: **audit records are the product here, not a side effect.** Deleting the workspace after the export window deletes the audit trail. This is not softened — an ops lead who wants records past cancellation must export within the 90 days; there is no extended-retention tier in v1.
- **Per-request immutability** (04 §4, UX §7): a submitted request is never mutated; the only "change" path is withdraw (audited) + resubmit (new kernel version). Retention deletes rows; it never edits a decided one before that.
- **Deletion path:** admin-only, double-confirmed. Cascade: `workspaces → admins, people, ooo_delegates, templates, template_versions, requests, action_tokens, subscriptions; audit_events; clocks`. One row survives, outside the cascade, in a separate `deletion_log` table (same pattern as ims-desk 05 §3, for the same reason — `audit_events` itself is cascaded away): `{action: 'workspace:deleted', workspace_id, actor, timestamp, row_counts}`, no payload.

## 6. Audit integrity

- Kernel hash chain per subject (kernel §4, frozen) — every `requests` row's history is independently verifiable.
- **Identity binding per 04 §3** on every actor field: Slack user id for Slack actions, verified email + IP for email-link actions, magic-link-verified or `self-declared` for web-form submitters. No anonymous actor rows.
- **Notification events are audit events**, not side effects: every step-open and every reminder fire writes a row naming the channel(s) actually used ("Slack + email"). This is the record's answer to "I never received it" — the point is not to prove receipt, only that the notification was sent, when, and by what channel.
- **Manager-map-as-at stamps:** `requests.chain_snapshot` carries the resolved chain plus the manager-map version it resolved against ("step 1 resolved to R. Sharma, manager map as at 9 Sep" — PRD round-2 amendments). A later manager-map edit never rewrites a past request's stamp.
- **Scope honesty:** tamper-evident within our database (verifiable hash chain), **not notarised** — no external timestamp authority, no blockchain anchor (kernel §4). The PDF audit pack (Company plan) states its scope line honestly: "decision record; supporting documents by reference" — file uploads stay excluded per D-015, so the pack never implies it holds documents it doesn't.

## 7. Secrets & keys

`.env.example` (apps/approvals):

| Key | Scope | Notes |
|---|---|---|
| `SLACK_SIGNING_SECRET` | server-only | verifies every inbound Slack call before handler code runs (§1) |
| `SLACK_BOT_TOKEN` | server-only | `chat:write` etc.; never in a client bundle |
| `GOOGLE_OAUTH_CLIENT_ID` | public | Supabase Auth Google provider, basic-profile scope only |
| `GOOGLE_OAUTH_CLIENT_SECRET` | server-only | held by Supabase Auth config, not app code |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | RLS is the actual boundary (§2) |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only | RPC routes, cron, Slack/email handlers only — never in RSC or client component path |
| `MOR_WEBHOOK_SECRET` (LS/Paddle) | server-only | HMAC verification of billing webhooks (`payments-and-mor.md` §4) |
| `RESEND_API_KEY` | server-only | reminders, digests, fallback notices |
| `SENTRY_DSN` | public (client) + server | not secret by design |
| `CRON_SECRET` | server-only | shared secret on every `/api/cron/*` request (reminder engine, digests) |

## 8. PCI scope

**None.** Approvals never collects, sees, or logs a card number — checkout runs entirely on the MoR's hosted page; the app receives only a subscription reference and webhook events. Webhook handling is signature-verified and idempotent on event id (`payments-and-mor.md` §4).

## 9. Threat notes

| Threat | Mitigation |
|---|---|
| Slack signature replay | Signature check includes the request timestamp; reject anything outside a ~5-minute window even with a valid signature |
| Slash-command / interactivity forgery | Signature verification (§1) on every inbound call — a forged payload without the signing secret is rejected before it reaches `submit_request`/`apply_step_action` |
| Email-action token forwarding | Single-use + address-bound (§1) **+ the action-time code (D-041)**: a forwarded link still needs a code sent to the original mailbox at the moment of action, so acting through it is delegation by the mailbox holder, who is accountable for it; the acting IP + address are recorded on the audit row regardless |
| Manager-map poisoning | `people.manager_person_id` writes are admin-only, via RPC, and audited — no requester or approver can redirect their own approval chain |
| Stalled-request info leak in reminders | DM/email reminder text carries minimal content (reference, amount, whose step) — not the full field dump — bounding what a forwarded or intercepted reminder exposes |

## 10. M2 checklist

- [ ] RLS suite green for every table in §2, run in CI against local `supabase start`.
- [ ] Token suite green: cross-request rejection, reuse rejection, expiry (§2).
- [ ] Slack scope grant matches §3 exactly — no `channels:history`, `im:history`, or `files:*` requested at install. Evidence: `apps/approvals/src/slack/manifest.test.ts` (M-402) and `apps/approvals/src/security/slack-methods.test.ts` (no member-enumerating method called; M-415) — AP-E-003 ruling.
- [ ] Retention implemented: cancellation → 90-day export window → hard-delete cascade, `deletion_log` row surviving it (§5).
- [ ] `.env.example` matches §7; CI check confirms `SUPABASE_SERVICE_ROLE_KEY` and `SLACK_BOT_TOKEN` never appear outside `app/api/`.
- [ ] MoR webhook signature verification has a unit test for a tampered-signature request returning a rejection, and one for a replayed event id being a no-op.
- [ ] Email action page: JS-free form POST path tested; token bound to address is asserted, not assumed; the action-time code round trip tested (wrong code, expired code, replay) — D-041.
