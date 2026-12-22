// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `@newideas/kernel-approvals/audit` — the audit-log writer alone (kernel §3,
 * §4), for a consumer without subjects or versions tables. Ids are typed
 * `Uuid` here: the kernel's columns are uuid, and a text key (a Shopify shop
 * domain) must fail at the boundary, not at the insert (D-040).
 */
import { type Actor, type AuditEventDraft, type Json, buildAuditEvent } from "../core/audit";
import { type Uuid, asUuid } from "../core/uuid";

export {
  type Actor,
  type ActorKind,
  type AuditEventDraft,
  type AuditEventRow,
  type Json,
  canonicalString,
  sealEvent,
} from "../core/audit";
export { type Uuid, asUuid } from "../core/uuid";
export { type AuditLog, appendToChain, memoryAuditLog } from "../store/index";
export { type ChainProblem, type ChainVerdict, verifyChain } from "../export/verify";

/** `buildAuditEvent` with uuid-typed ids, re-checked at runtime for untyped callers. */
export function auditDraft(input: {
  tenantId: Uuid;
  subjectId: Uuid;
  versionId: Uuid | null;
  action: string;
  fromState: string | null;
  toState: string | null;
  actor: Actor & { id: Uuid | null };
  reason?: string | null;
  contentHash?: string | null;
  meta?: { [key: string]: Json };
}): AuditEventDraft {
  const actorId = input.actor.id === null ? null : asUuid(input.actor.id);
  return buildAuditEvent({
    ...input,
    tenantId: asUuid(input.tenantId),
    subjectId: asUuid(input.subjectId),
    versionId: input.versionId === null ? null : asUuid(input.versionId),
    actor: { ...input.actor, id: actorId },
  });
}
