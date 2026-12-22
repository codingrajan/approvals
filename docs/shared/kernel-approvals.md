# Kernel A — the approval-state engine

> **Read this first.** This is the working spec by [Rajan Agarwal](https://github.com/codingrajan), published so the code
> comments make sense. It describes the intended product, so parts of it were never built, including payments, backups
> and some tests. The [package's README](../../packages/kernel-approvals/README.md) says what exists. Codes such as `D-028`, and files that are not in this
> repository, are explained in [REFERENCE-CODES.md](../REFERENCE-CODES.md).

**Status:** designed (Phase A). **Code location now:** none — first implementation lives inside `apps/ims-desk`. **Extraction trigger:** the day `proofline` starts (rule of two), as a dedicated milestone with tests proving ims-desk behaviour unchanged. **Change control:** the state-machine semantics and the audit-log schema in this document may not be changed by the Phase B session — that is an `ESCALATIONS.md` class ("kernel").

## 1. What the kernel is, in one paragraph

Three of the five products (`ims-desk`, `proofline`, `approvals`) are the same machine wearing different clothes: a **subject** (an invoice, an artwork version, a purchase request) moves through **named states** via **transitions** performed by **identified actors** under **clocks**, and every transition lands in an **append-only, tamper-evident audit log** that can be exported (PDF certificate, CSV, or product-specific JSON). `wholesalelists` reuses the chain-evaluation and audit parts but stores order state where Shopify owns it. `motionchart` shares nothing but the design foundation. The kernel is deliberately *not* a workflow engine: no BPMN, no canvas, no dynamic form runtime, no script hooks. It is a typed state machine plus an audit trail — the 20% of PLM change-control semantics small companies actually need.

## 2. Domain model

Seven concepts. Products rename them in UI but not in code.

| Kernel term | ims-desk | proofline | approvals | wholesalelists |
|---|---|---|---|---|
| **Tenant** | CA firm | freelancer/studio | Slack workspace | Shopify store |
| **Container** (grouping + clock scope) | client × tax-period cycle | project (per client) | form/workflow definition | — (Shopify order list) |
| **Subject** (the thing with a state) | invoice (supplier doc in IMS) | proof (one deliverable) | request | order |
| **Version** (immutable snapshot of subject content) | invoice as re-reported (GSTR-1A amendment) | artwork upload v1..vn | resubmission after rejection | — (orders don't version) |
| **Actor** | CA staff user | freelancer (auth) + client reviewer (named, zero-login) | requester, approver(s), delegate | company buyer, merchant approver |
| **Transition** | accept / reject / pending | approve / request changes | approve / reject / delegate | approve / reject |
| **Clock** | statutory: deemed accept at GSTR-2B generation (14th) | none in v1 (informational age only) | SLA: 48h reminder per step | optional reminder |

**Identity levels for actors** (this is what makes proofline's zero-login legally meaningful and is why identity is kernel, not product):
- `authenticated` — Supabase Auth user (tenant members).
- `named_external` — no account; identified by magic-link token + captured name, email, IP, user agent, timestamp at the moment of action. The capture is part of the audit event, not the user record.

## 3. The base state machine, and each product as an override

### Base machine

```
        ┌────────────────────────────┐
DRAFT ──► OPEN ──► DECIDED(outcome) │   outcome ∈ {APPROVED, REJECTED}
        │    │                      │
        │    └──► RETURNED ──► (new version) ──► OPEN
        └────────────────────────────┘
```

- `DRAFT` — subject exists, not yet submitted for decision. Skippable (ims-desk subjects are born `OPEN` on import).
- `OPEN` — awaiting decision by the actor(s) the **decision policy** names.
- `RETURNED` — decided "not yet": changes requested / marked pending. Non-terminal; a new version (or new information) reopens.
- `DECIDED` — terminal per version, with an outcome. Reopening requires a new version, never mutation of the decided one. **Invariant: a decided (version, subject) pair is immutable forever.** This invariant is what makes the audit log worth exporting.

**Supersession (clarification, D-031 — additive; the invariant and semantics above are unchanged):** reopening after `DECIDED` always means creating a **new version** that carries a `supersedes_version_id` pointer to the decided one, with the creation and its reason logged as audit events. Two named cases: **amendment** — the new version carries new content (ims-desk's GSTR-1A re-report); and **revocation** — the content is unchanged and the decision round itself is being reopened (proofline's F4), recorded via a product-namespaced action (e.g. `proofline:revoke`). The decided version's record, certificate, and hash chain remain true forever; the subject's current state simply moves to the superseding version. `supersedes_version_id` is store-layer DDL (§6 layer 2), not part of the frozen audit schema, which is untouched.

A **decision policy** attached to the container defines *who* may transition and in what arrangement:
- `single` — one named decider (proofline v1: one named approver; ims-desk: the CA acting for the client).
- `chain` — ordered steps; each step is one approver or a parallel group with quorum=all; steps may carry an amount-threshold guard and a delegate. (approvals: full use; wholesalelists: thresholds + delegated approver.)

**`single` (clarification, KN-E-001 / D-071 — additive; the line above and the semantics are unchanged):** `single` names a non-empty list of deciders and takes one decision; any one listed decider may make it, and the first valid decision decides the version. A list of one is the original reading. Quorum and ordering belong to `chain`.

A **clock** attached to a state defines what time does:
- `reminder(interval)` — emit notification, no state change (approvals: 48h).
- `deemed(outcome, deadline)` — at deadline, the kernel itself performs the transition and records actor = `system:deemed`, citing the rule (ims-desk: deemed accept at 2B generation on the 14th — statutory, immovable; **build to the 14th; open question #4 in the report requires confirming against the GSTN advisory PDF before ims-desk M2**).

### ims-desk as an override — and the honest cost accounting

ims-desk fits the state machine but **uses none of the chain policy** — the decider is always one CA acting per client. Its real complexity is elsewhere: **match classification** (matched / mismatched / supplier-not-filed) is *computed metadata* on the subject, NOT a state — it recommends an action but the state only changes when the CA (or the statutory clock) acts. Keeping classification out of the state machine is the single most important boundary decision in this document: reconciliation logic is product code, decision recording is kernel.

```
(import) ──► OPEN[NO_ACTION] ──► ACCEPTED | REJECTED | RETURNED[PENDING]
                   │                                        │
                   └──── deemed(ACCEPTED, 2B-generation) ◄──┘  (statute also deems pended-then-unactioned invoices in later periods per rule; confirm advisory)
```

State labels map: `ACCEPTED`/`REJECTED` = `DECIDED(outcome)`, `PENDING` = `RETURNED` (non-terminal, carries a reason, persists across months — the report's "persistent log of rejected/pended invoices with reasons"). A GSTR-1A amendment arrives as a **new version** of the same subject, reopening it — exactly the base machine's reopen rule. Cost of the fit: near zero. What ims-desk adds as pure product code: import/column-mapping, matching rules, the chase list, offline-tool JSON export.

### proofline as an override

```
(upload vN) ──► OPEN[IN_REVIEW] ──► APPROVED (signed) | RETURNED[CHANGES_REQUESTED] ──► (upload vN+1)
```

Policy `single` with a `named_external` decider. The **sign-off** is `DECIDED(APPROVED)` performed by a `named_external` actor — the audit event's identity capture (name, email, IP, UA, timestamp, content hash of the approved version) *is* the signature; the PDF export renders it as a certificate. The **release gate** (watermarked preview → pay via freelancer's own link → download unlock) is product code layered *after* `APPROVED`: a `released` flag on the proof, flipped manually in v1. The kernel's only involvement is that the flip is itself an audit event. Money never touches kernel or product.

### approvals as an override

```
DRAFT ──► OPEN[step 1] ──► OPEN[step 2] … ──► APPROVED | REJECTED
              │ delegate (audit event, same step)
              │ reminder(48h) per step
              └► REJECTED at any step is terminal for that version; resubmit = new version
```

Policy `chain`, full use: threshold guards (route by amount), sequential steps, parallel groups (all must approve), per-step delegation (delegation is an audit event and a step reassignment, not a state). This is the maximal consumer of the kernel; if a kernel capability isn't needed by approvals, it probably shouldn't exist.

### wholesalelists — partial reuse, stated plainly

Shopify owns the order object and its lifecycle; the app cannot be the system of record for order state. What it reuses from the kernel: the **chain evaluator** (pure TypeScript: given a policy definition + an order amount + who has acted, return current step / required approvers / final outcome) and the **audit-log schema + hash chain** (stored in the app's own Supabase). What it does not reuse: subjects/versions/containers as Postgres rows (the "subject" is a Shopify order id + a cached snapshot). Cost: the kernel package must keep the chain evaluator and audit-log writer importable without the rest of the schema — this constraint shapes the package layout in §6. Benefit: approval semantics and audit exports stay identical across all four products, which is the point.

## 4. Audit log — schema and integrity (frozen; changes are an escalation)

Append-only table, one row per event. No UPDATE, no DELETE — enforced by RLS (no update/delete policies) *and* a `REVOKE UPDATE, DELETE` belt-and-braces grant.

```sql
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
```

- **Hash chain is per subject** (not global): verifiable independently per proof/request/invoice, which is what an auditor or a disputing client actually asks for. Computed in a Postgres trigger so no client can write an unchained row.
- **Actor fields are snapshots**, never foreign keys to be joined at render time — a renamed or deleted user must not rewrite history.
- **Exports:** PDF (proofline sign-off certificate, approvals audit export — rendered from these rows + verification of the chain), CSV (approvals, ims-desk), IMS offline-tool JSON (ims-desk — product exporter reading kernel state + product metadata).
- **Timestamps** are server-side (`now()` in trigger). v1 integrity claim is "tamper-evident within our database", not notarised proof; no external timestamp authority (would violate cost rules; noted in each product's `05-security-privacy.md`).

## 5. Clocks

A `clocks` table (subject_id, kind `reminder|deemed`, fire_at, recurrence, payload) drained by **Vercel cron / Supabase scheduled function** — no resident server (builder-unattended rule). Firing a `deemed` clock executes the transition inside a single transaction with the audit write. Firing a `reminder` enqueues a notification (email via Resend; Slack via Bolt for approvals). Missed-fire tolerance: crons run at least every 15 min; all deadline semantics are date-boundary (IST for ims-desk), so ±15 min is immaterial — stated here so nobody builds a tighter loop.

## 6. Package boundary (extraction target: `packages/kernel-approvals`)

Layered so wholesalelists can import layer 1 without layers 2–3:

1. **`core`** (pure TS, zero deps): state-machine types + `transition(machineDef, state, event) → {state', auditDraft} | Violation`; chain evaluator; canonical-JSON + hash-chain functions. 100% unit-testable, no I/O.
2. **`store`** (Supabase-coupled): canonical DDL (subjects, versions, policies, clocks, audit_events), the audit trigger, RLS templates per tenancy model, typed writers/readers.
3. **`export`** (PDF/CSV renderers over audit rows + chain verification).

Products own: all UI; notification transports; form/field definitions (approvals' form builder is product code); matching/classification (ims-desk); media storage and watermarking (proofline); Shopify integration (wholesalelists). **Products may extend `action` with namespaced values and stuff `meta`; they may not add states, alter transition legality, or touch the audit schema.**

## 7. What the kernel refuses to be (write-once, check at every review)

No inbound intake/queue/SLA-to-resolution semantics (exclusion item 10 — ticketing; the `approvals` boundary). No parts/BOM/document lifecycles (item 3 — PLM). No workflow canvas or user-defined states. No cross-tenant or cross-product data sharing. No payment custody — kernel records that money moved; it never moves it.
