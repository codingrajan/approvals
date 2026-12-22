// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Chain verification over exported audit rows (kernel §4 "rendered from these
 * rows + verification of the chain"; §6 layer 3). Recomputes every subject's
 * chain with the core seal; the rows may arrive in any order.
 */
import { type AuditEventDraft, canonicalString, sha256Hex } from "../core/audit";

export type ChainProblem = "seq_gap" | "prev_mismatch" | "hash_mismatch";

export type ChainVerdict =
  | { ok: true; subjects: number; events: number }
  | { ok: false; subjectId: string; seq: number; problem: ChainProblem };

/** Recompute every subject's chain from exported rows (any order). */
export async function verifyChain(
  rows: ReadonlyArray<AuditEventDraft & { seq: number; prev_hash: string; this_hash: string }>,
): Promise<ChainVerdict> {
  const bySubject = new Map<string, (typeof rows)[number][]>();
  for (const r of rows) {
    const list = bySubject.get(r.subject_id) ?? [];
    list.push(r);
    bySubject.set(r.subject_id, list);
  }
  for (const [subjectId, list] of bySubject) {
    list.sort((a, b) => a.seq - b.seq);
    let prev = "genesis";
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.seq !== i + 1) return { ok: false, subjectId, seq: r.seq, problem: "seq_gap" };
      if (r.prev_hash !== prev) {
        return { ok: false, subjectId, seq: r.seq, problem: "prev_mismatch" };
      }
      if ((await sha256Hex(canonicalString(r))) !== r.this_hash) {
        return { ok: false, subjectId, seq: r.seq, problem: "hash_mismatch" };
      }
      prev = r.this_hash;
    }
  }
  return { ok: true, subjects: bySubject.size, events: rows.length };
}
