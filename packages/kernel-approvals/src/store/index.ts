// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `@newideas/kernel-approvals/store` — the persistence seam (kernel doc §6 layer 2).
 *
 * In Postgres the store is SQL: the consumer pastes `@newideas/kernel-approvals/sql`
 * (the frozen `audit_events` DDL + `audit_events_seal()`) into its 0001 migration and
 * the trigger seals every row. `AuditLog` is the same contract for code that reads
 * and writes it; `appendToChain` is the trigger's seal for a store that has no
 * trigger (an in-browser or in-memory stand-in for the database).
 */
import { type AuditEventDraft, type AuditEventRow, sealEvent } from "../core/audit";

export interface AuditLog {
  /** Seal `draft` onto its subject's chain and store it; returns the stored row. */
  append(draft: AuditEventDraft): Promise<AuditEventRow>;
  /** One subject's events, oldest first. */
  list(subjectId: string): Promise<AuditEventRow[]>;
}

/** Seal `draft` onto `chain` (one subject's rows, oldest first); returns the row and the new chain, unwritten. */
export async function appendToChain(
  chain: readonly AuditEventRow[],
  draft: AuditEventDraft,
  stamp: { id: string; created_at: string },
): Promise<{ row: AuditEventRow; all: AuditEventRow[] }> {
  const sealed = await sealEvent(draft, chain.at(-1) ?? null);
  const row: AuditEventRow = { ...sealed, id: stamp.id, created_at: stamp.created_at };
  return { row, all: [...chain, row] };
}

/** The reference `AuditLog`: per-subject chains in memory. */
export function memoryAuditLog(opts: { id?: () => string; now?: () => string } = {}): AuditLog {
  const id = opts.id ?? (() => globalThis.crypto.randomUUID());
  const now = opts.now ?? (() => new Date().toISOString());
  const chains = new Map<string, AuditEventRow[]>();
  return {
    async append(draft) {
      const { row, all } = await appendToChain(chains.get(draft.subject_id) ?? [], draft, {
        id: id(),
        created_at: now(),
      });
      chains.set(draft.subject_id, all);
      return structuredClone(row);
    },
    async list(subjectId) {
      return structuredClone(chains.get(subjectId) ?? []);
    },
  };
}
