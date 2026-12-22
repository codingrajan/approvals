// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type AuditEventRow, sealEvent } from "../core/audit";
import { S, golden } from "../golden.testkit";
import { verifyChain } from "./verify";

// Moved from apps/ims-desk/src/kernel/audit.test.ts at K1, plus the spliced-chain case.

describe("verifyChain — recompute from exported rows", () => {
  it("a valid export verifies, in any row order", async () => {
    const rows = golden().reverse();
    expect(await verifyChain(rows)).toEqual({ ok: true, subjects: 1, events: 2 });
  });

  it("an empty export verifies as zero subjects", async () => {
    expect(await verifyChain([])).toEqual({ ok: true, subjects: 0, events: 0 });
  });

  it("an edited field breaks the event's hash", async () => {
    const rows = golden();
    rows[0] = { ...rows[0], reason: "edited later" };
    expect(await verifyChain(rows)).toMatchObject({
      ok: false,
      subjectId: S,
      seq: 1,
      problem: "hash_mismatch",
    });
  });

  it("a deleted event breaks the chain", async () => {
    const rows = golden().slice(1);
    expect(await verifyChain(rows)).toMatchObject({ ok: false, seq: 2, problem: "seq_gap" });
  });

  it("a re-linked event (prev_hash rewritten) is caught", async () => {
    const rows = golden();
    rows[1] = { ...rows[1], prev_hash: "genesis" };
    expect(await verifyChain(rows)).toMatchObject({ ok: false, seq: 2, problem: "prev_mismatch" });
  });

  it("a spliced chain — every row self-consistent, links re-ordered — is refused", async () => {
    // e2's content sealed at seq 1, e1's sealed after it: each this_hash is honest
    // over its own fields, but the second row does not link to the first.
    const [e1, e2] = golden();
    const first = (await sealEvent(e2, null)) as AuditEventRow;
    const second = (await sealEvent(e1, {
      seq: 1,
      this_hash: "not-the-first-row",
    })) as AuditEventRow;
    expect(await verifyChain([first, second])).toMatchObject({
      ok: false,
      seq: 2,
      problem: "prev_mismatch",
    });
  });

  it("chains are per subject: two subjects verify independently", async () => {
    const other = (await sealEvent(
      { ...golden()[1], subject_id: "00000000-0000-4000-8000-00000000d002" },
      null,
    )) as AuditEventRow;
    expect(await verifyChain([...golden(), other])).toEqual({ ok: true, subjects: 2, events: 3 });
  });
});
