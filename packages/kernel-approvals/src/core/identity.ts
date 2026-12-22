// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Actor identity (docs/shared/kernel-approvals.md §2) and the `single`
 * decision policy (§3).
 *
 * `named_external` is the zero-login level: no account, identified at the
 * moment of action by what the product captured — name, email, IP, user
 * agent — with the timestamp added by the seal (`created_at`). The capture
 * is part of the audit event, never a user record, so it is refused rather
 * than recorded blank. Who may act (proofline's one-time approve grant) is
 * product code; the capture records who did.
 */
import type { Actor } from "./audit";
import type { Violation } from "./machine";

export interface NamedExternalCapture {
  name: string;
  email: string;
  ip: string;
  ua: string;
}

export type CaptureViolationCode = "capture_incomplete" | "capture_invalid";

const FIELDS = ["name", "email", "ip", "ua"] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** A host address Postgres `inet` accepts (no mask: a captured client is one host). */
function isHostIp(ip: string): boolean {
  if (IPV4.test(ip)) return true;
  if (!ip.includes(":") || !/^[0-9a-fA-F:.]+$/.test(ip)) return false;
  if ((ip.match(/::/g) ?? []).length > 1) return false;
  try {
    return new URL(`http://[${ip}]/`).hostname !== "";
  } catch {
    return false;
  }
}

export function captureNamedExternal(
  c: Partial<Record<keyof NamedExternalCapture, string | null>>,
): { ok: true; actor: Actor } | Violation<CaptureViolationCode> {
  const v: Partial<NamedExternalCapture> = {};
  for (const f of FIELDS) {
    const value = c[f]?.trim();
    if (!value) {
      return {
        ok: false,
        code: "capture_incomplete",
        message: `a named_external action needs ${f}`,
      };
    }
    v[f] = value;
  }
  const { name, email, ip, ua } = v as NamedExternalCapture;
  if (!EMAIL.test(email)) {
    return { ok: false, code: "capture_invalid", message: `"${email}" is not an email address` };
  }
  if (!isHostIp(ip)) {
    return { ok: false, code: "capture_invalid", message: `"${ip}" is not a host IP address` };
  }
  return { ok: true, actor: { kind: "named_external", id: null, name, email, ip, ua } };
}

/** Who a `single` policy names: a tenant member by user id, or an external decider by email. */
export type Decider =
  | { kind: "authenticated"; id: string }
  | { kind: "named_external"; email: string };

/**
 * §3 `single` (KN-E-001, reading b): one decision, made by any one of a named,
 * non-empty list of deciders — the first valid decision decides the version,
 * and the DECIDED invariant refuses every later one. Quorum and order are
 * `chain`'s. Build it with `singlePolicy`, which refuses what the type cannot.
 */
export interface SinglePolicy {
  kind: "single";
  deciders: [Decider, ...Decider[]];
}

function deciderKey(d: Decider): string {
  return d.kind === "authenticated"
    ? `authenticated:${d.id}`
    : `named_external:${d.email.toLowerCase()}`;
}

/** Refuses an empty list and duplicates (same user id; same email, ignoring case). */
export function singlePolicy(deciders: readonly Decider[]): SinglePolicy {
  if (deciders.length === 0) throw new Error("a single policy names at least one decider");
  const seen = new Set<string>();
  for (const d of deciders) {
    const key = deciderKey(d);
    if (seen.has(key)) throw new Error(`a single policy names ${key} twice`);
    seen.add(key);
  }
  return { kind: "single", deciders: [...deciders] as SinglePolicy["deciders"] };
}

/** May `actor` decide under `policy`? Null when the actor is any listed decider. */
export function authorize(policy: SinglePolicy, actor: Actor): Violation<"not_decider"> | null {
  const matches = (d: Decider) =>
    d.kind === "authenticated"
      ? actor.kind === "authenticated" && actor.id === d.id
      : actor.kind === "named_external" &&
        (actor.email ?? "").toLowerCase() === d.email.toLowerCase();
  return policy.deciders.some(matches)
    ? null
    : {
        ok: false,
        code: "not_decider",
        message: "only a decider this policy names may decide this version",
      };
}
