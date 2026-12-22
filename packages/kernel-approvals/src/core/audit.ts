// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Kernel audit events (docs/shared/kernel-approvals.md §4 — schema frozen).
 * The `core` layer's canonical-JSON + hash-chain functions (§6 layer 1).
 *
 * Two jobs, kept apart:
 *   - `buildAuditEvent` is what a product composes: a draft with no seq and
 *     no hashes. In Postgres, `audit_events_seal()` assigns all three; the
 *     client never computes the chain it submits.
 *   - `sealEvent` reproduces that seal byte for byte, for the places that
 *     need it: an in-memory store standing in for the database (`/store`
 *     `appendToChain`) and verification of exported rows (`/export`).
 *
 * The canonical form is the one `audit_events_seal()` in
 * sql/audit_events.v1.sql concatenates: the fields below, text as Postgres
 * renders it (uuid lowercase, bigint decimal, inet with its mask, jsonb in
 * its normalised output form), '' for null, joined by '|', then sha256 hex.
 * The golden vector in golden.testkit.ts and ims-desk's
 * supabase/tests/kernel.test.sql pins both sides to the same two hashes.
 */

export type ActorKind = "authenticated" | "named_external" | "system";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** The client-composed part of an `audit_events` row. */
export interface AuditEventDraft {
  tenant_id: string;
  subject_id: string;
  version_id: string | null;
  action: string;
  from_state: string | null;
  to_state: string | null;
  actor_kind: ActorKind | string;
  actor_id: string | null;
  actor_name: string;
  actor_email: string | null;
  actor_ip: string | null;
  actor_ua: string | null;
  reason: string | null;
  content_hash: string | null;
  /** An object, or the raw `meta::text` of an exported row (kept verbatim). */
  meta: { [key: string]: Json } | string;
}

/** A sealed row, as stored / exported. */
export interface AuditEventRow extends AuditEventDraft {
  id: string;
  seq: number;
  prev_hash: string;
  this_hash: string;
  created_at: string;
}

export interface Actor {
  kind: ActorKind;
  id: string | null;
  name: string;
  email?: string | null;
  ip?: string | null;
  ua?: string | null;
}

export function buildAuditEvent(input: {
  tenantId: string;
  subjectId: string;
  versionId: string | null;
  action: string;
  fromState: string | null;
  toState: string | null;
  actor: Actor;
  reason?: string | null;
  contentHash?: string | null;
  meta?: { [key: string]: Json };
}): AuditEventDraft {
  return {
    tenant_id: input.tenantId,
    subject_id: input.subjectId,
    version_id: input.versionId,
    action: input.action,
    from_state: input.fromState,
    to_state: input.toState,
    actor_kind: input.actor.kind,
    actor_id: input.actor.id,
    actor_name: input.actor.name,
    actor_email: input.actor.email ?? null,
    actor_ip: input.actor.ip ?? null,
    actor_ua: input.actor.ua ?? null,
    reason: input.reason ?? null,
    content_hash: input.contentHash ?? null,
    meta: input.meta ?? {},
  };
}

const utf8 = new TextEncoder();

function compareKeys(a: string, b: string): number {
  // jsonb stores object keys shorter-first, then by memcmp of their bytes.
  const ab = utf8.encode(a);
  const bb = utf8.encode(b);
  if (ab.length !== bb.length) return ab.length - bb.length;
  for (let i = 0; i < ab.length; i++) {
    if (ab[i] !== bb[i]) return ab[i] - bb[i];
  }
  return 0;
}

function jsonString(s: string): string {
  // Postgres escape_json: \" \\ \b \f \n \r \t, other controls as \u00XX.
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/**
 * `value::jsonb::text`. Numbers render as JS prints them, which equals
 * Postgres for integers and for decimals without trailing zeros; a numeric
 * with scale (2.50) survives only as raw text — see `AuditEventDraft.meta`.
 */
export function jsonbText(value: Json): string {
  if (value === null) return "null";
  if (typeof value === "string") return jsonString(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("jsonb cannot hold a non-finite number");
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(", ")}]`;
  const keys = Object.keys(value).sort(compareKeys);
  return `{${keys.map((k) => `${jsonString(k)}: ${jsonbText(value[k])}`).join(", ")}}`;
}

/** `value::inet::text` — a bare host address renders with its full mask. */
export function inetText(ip: string | null): string {
  if (ip === null || ip === "") return "";
  if (ip.includes("/")) return ip;
  return ip.includes(":") ? `${ip}/128` : `${ip}/32`;
}

/** The exact string `audit_events_seal()` hashes, for a row that already has seq + prev_hash. */
export function canonicalString(e: AuditEventDraft & { seq: number; prev_hash: string }): string {
  const meta = typeof e.meta === "string" ? e.meta : jsonbText(e.meta);
  return [
    e.tenant_id,
    e.subject_id,
    e.version_id ?? "",
    String(e.seq),
    e.action,
    e.from_state ?? "",
    e.to_state ?? "",
    e.actor_kind,
    e.actor_id ?? "",
    e.actor_name,
    e.actor_email ?? "",
    inetText(e.actor_ip),
    e.actor_ua ?? "",
    e.reason ?? "",
    e.content_hash ?? "",
    meta,
    e.prev_hash,
  ].join("|");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", utf8.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The seal, as the trigger performs it: seq and prev_hash from the subject's
 * last event (or 1 / 'genesis'), then this_hash. Any seq/hash on the input
 * is discarded, as the trigger discards it.
 */
export async function sealEvent<T extends AuditEventDraft>(
  draft: T,
  last: { seq: number; this_hash: string } | null,
): Promise<T & { seq: number; prev_hash: string; this_hash: string }> {
  const seq = (last?.seq ?? 0) + 1;
  const prev_hash = last?.this_hash ?? "genesis";
  const withLink = { ...draft, seq, prev_hash };
  return { ...withLink, this_hash: await sha256Hex(canonicalString(withLink)) };
}
