// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { AuditEventRow } from "./core/audit";

/**
 * Golden vector: these two rows were inserted into `audit_events` on the
 * migration-probe cluster and the hashes are what `audit_events_seal()`
 * wrote. ims-desk's supabase/tests/kernel.test.sql asserts the same two
 * hashes, so the SQL seal (sql/audit_events.v1.sql) and the JS
 * recomputation are pinned to one contract.
 */
export const T = "00000000-0000-4000-8000-00000000f001";
export const S = "00000000-0000-4000-8000-00000000d001";
export const V = "00000000-0000-4000-8000-00000000b001";
export const A = "00000000-0000-4000-8000-00000000a001";
export const GOLDEN_1 = "206c9fa58518de84e0deedecacee8acb4bd6afb3ca7eb393533f4d89a3084f21";
export const GOLDEN_2 = "4fcb773b1ea443849534a200a6a20f9b287789ca377ead59d13d78b5d78667e1";

export function golden(): AuditEventRow[] {
  const base = {
    tenant_id: T,
    subject_id: S,
    version_id: V,
    actor_kind: "authenticated",
    actor_id: A,
    actor_name: "admin@probe.invalid",
    content_hash: null,
    created_at: "2026-09-21T00:00:00Z",
  } as const;
  return [
    {
      ...base,
      id: "e1",
      seq: 1,
      action: "return",
      from_state: "open",
      to_state: "pending",
      actor_email: "admin@probe.invalid",
      actor_ip: "10.0.0.1",
      actor_ua: "probe/1",
      reason: "awaiting debit note",
      meta: { b: 1, aa: "x" },
      prev_hash: "genesis",
      this_hash: GOLDEN_1,
    },
    {
      ...base,
      id: "e2",
      seq: 2,
      action: "approve",
      from_state: "pending",
      to_state: "accepted",
      actor_email: null,
      actor_ip: null,
      actor_ua: null,
      reason: null,
      meta: {},
      prev_hash: GOLDEN_1,
      this_hash: GOLDEN_2,
    },
  ];
}
