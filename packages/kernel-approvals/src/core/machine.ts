// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The kernel's base state machine (docs/shared/kernel-approvals.md §3).
 * Pure: no I/O, no clock, no ids.
 *
 *   DRAFT ──► OPEN ──► DECIDED(outcome)
 *               │
 *               └──► RETURNED ──► (new version) ──► OPEN
 *
 * A product labels the states (ims-desk's `accepted`, proofline's
 * `approved`) and maps each label to one of the four base states; the
 * machine enforces what the base state means. DECIDED is terminal per
 * version: reopening is never a transition, it is `supersede`, which mints a
 * new version pointing at the decided one (D-031).
 *
 * Products may add refusals (§6: "they may not add states, alter transition
 * legality") through two hooks, run in a fixed order:
 *
 *   unknown action → DECIDED → gate(subject, action) → reason → guard(subject, req)
 *
 * `gate` says whether the subject can be acted on at all (and is asked with
 * `null` by the clock); `guard` refuses one validated request.
 */

/** The four base states (§3). */
export type BaseState = "draft" | "open" | "returned" | "decided";

/** What a decision action does: the product state it lands in, and how it is audited (§4 `action`). */
export interface ActionSpec<S extends string, AA extends string> {
  to: S;
  auditAction: AA;
  needsReason: boolean;
}

/** The least the machine needs to know about a subject. */
export interface MachineSubject<S extends string> {
  state: S;
  currentVersionId: string;
}

export interface ActionRequest<A extends string> {
  action: A;
  reason?: string | null;
}

export type BaseViolationCode = "unknown_action" | "decided" | "reason_required";

export interface Violation<C extends string = string> {
  ok: false;
  code: C;
  message: string;
}

export interface Transition<S extends string, AA extends string> {
  ok: true;
  from: S;
  to: S;
  auditAction: AA;
  versionId: string;
  reason: string | null;
}

export interface MachineDef<
  S extends string,
  A extends string,
  AA extends string,
  C extends string,
  X extends MachineSubject<S>,
  R extends ActionRequest<A>,
> {
  /** Every product state label → the base state it is. */
  base: Record<S, BaseState>;
  actions: Record<A, ActionSpec<S, AA>>;
  /** The `deemed(outcome, deadline)` clock's transition (§3), when the product has one. */
  deem?: { to: S; auditAction: AA };
  /** Is the subject actionable at all? `action` is null when the clock asks. */
  gate?(subject: X, action: A | null): Violation<C> | null;
  /** Product refusal of one request, after its reason is validated. */
  guard?(subject: X, req: R, reason: string | null): Violation<C> | null;
}

function violation<C extends string>(code: C, message: string): Violation<C> {
  return { ok: false, code, message };
}

export function transition<
  S extends string,
  A extends string,
  AA extends string,
  C extends string,
  X extends MachineSubject<S>,
  R extends ActionRequest<A>,
>(
  def: MachineDef<S, A, AA, C, X, R>,
  s: X,
  req: R,
): Transition<S, AA> | Violation<BaseViolationCode | C> {
  const spec = Object.hasOwn(def.actions, req.action) ? def.actions[req.action] : undefined;
  if (!spec) return violation("unknown_action", `unknown action "${String(req.action)}"`);

  if (def.base[s.state] === "decided") {
    return violation(
      "decided",
      `this version is already ${s.state}; only a new version reopens it`,
    );
  }
  const gated = def.gate?.(s, req.action);
  if (gated) return gated;

  const reason = req.reason?.trim() || null;
  if (spec.needsReason && reason === null) {
    return violation("reason_required", `a reason is required to ${req.action}`);
  }

  const guarded = def.guard?.(s, req, reason);
  if (guarded) return guarded;

  return {
    ok: true,
    from: s.state,
    to: spec.to,
    auditAction: spec.auditAction,
    versionId: s.currentVersionId,
    reason,
  };
}

/** The `deemed` clock firing: the kernel performs the transition itself (§3, actor `system:deemed`). */
export function deem<
  S extends string,
  A extends string,
  AA extends string,
  C extends string,
  X extends MachineSubject<S>,
  R extends ActionRequest<A>,
>(def: MachineDef<S, A, AA, C, X, R>, s: X): Transition<S, AA> | Violation<"decided" | C> {
  if (!def.deem) throw new Error("this machine definition has no deemed clock");
  if (def.base[s.state] === "decided") return violation("decided", `already ${s.state}`);
  const gated = def.gate?.(s, null);
  if (gated) return gated;
  return {
    ok: true,
    from: s.state,
    to: def.deem.to,
    auditAction: def.deem.auditAction,
    versionId: s.currentVersionId,
    reason: null,
  };
}

/** The part of a version row the kernel reasons about; products carry their own fields beside it. */
export interface VersionBase {
  id: string;
  seq: number;
  supersedesVersionId: string | null;
  /** The version's change-detection key (sha256 of its content). */
  contentHash: string;
}

export type SupersedeResult<V extends VersionBase> =
  | { changed: false }
  | { changed: true; version: V };

/**
 * The D-031 amendment writer. The same content is idempotent; new content
 * mints the next version pointing back at the current one — which is never
 * mutated. The new version inherits the current one's product fields unless
 * `next` overrides them; the caller stores it beside the current one and
 * moves the subject onto it.
 */
export function supersede<V extends VersionBase>(
  current: V,
  next: Partial<Omit<V, "seq" | "supersedesVersionId">> & { id: string; contentHash: string },
): SupersedeResult<V> {
  if (next.contentHash === current.contentHash) return { changed: false };
  return {
    changed: true,
    version: { ...current, ...next, seq: current.seq + 1, supersedesVersionId: current.id },
  };
}

export type RevokeViolationCode = "not_decided" | "not_current" | "reason_required";

const NAMESPACED = /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/;

/**
 * The D-031 revocation writer: the decision round of a DECIDED version is
 * reopened on a new version carrying the same content and pointing back at the
 * decided one, which is never written. The audit action is the product's own
 * namespaced one (e.g. `proofline:revoke`); who may revoke, and within what
 * grace window, is product code.
 */
export function revoke<
  S extends string,
  A extends string,
  AA extends string,
  C extends string,
  X extends MachineSubject<S>,
  R extends ActionRequest<A>,
  V extends VersionBase,
>(
  def: MachineDef<S, A, AA, C, X, R>,
  s: X,
  current: V,
  req: { id: string; reason?: string | null; auditAction: string },
):
  | { ok: true; version: V; from: S; to: S; auditAction: string; reason: string }
  | Violation<RevokeViolationCode> {
  if (!NAMESPACED.test(req.auditAction)) {
    throw new Error(
      `a revocation's audit action must be namespaced (<product>:<action>), got "${req.auditAction}"`,
    );
  }
  const opens = (Object.keys(def.base) as S[]).filter((k) => def.base[k] === "open");
  if (opens.length !== 1) {
    throw new Error(
      `a revocation reopens on exactly one OPEN state; this definition maps ${opens.length}`,
    );
  }
  if (def.base[s.state] !== "decided") {
    return violation(
      "not_decided",
      `only a decided version can be revoked; this one is ${s.state}`,
    );
  }
  if (current.id !== s.currentVersionId) {
    return violation(
      "not_current",
      `${current.id} is not the subject's current version (${s.currentVersionId})`,
    );
  }
  const reason = req.reason?.trim() || null;
  if (reason === null) return violation("reason_required", "a reason is required to revoke");
  return {
    ok: true,
    version: { ...current, id: req.id, seq: current.seq + 1, supersedesVersionId: current.id },
    from: s.state,
    to: opens[0],
    auditAction: req.auditAction,
    reason,
  };
}
