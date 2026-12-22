// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { buildAuditEvent } from "../core/audit";
import { verifyChain } from "../export/verify";
import { GOLDEN_1, GOLDEN_2, golden } from "../golden.testkit";
import { appendToChain, memoryAuditLog } from "./index";

function draft(i: 0 | 1) {
  const { id: _i, seq: _s, prev_hash: _p, this_hash: _t, created_at: _c, ...d } = golden()[i];
  return d;
}

describe("appendToChain — the seal applied to an in-memory chain", () => {
  it("seals onto the chain's last row and returns the row and the new chain, unwritten", async () => {
    const empty: never[] = [];
    const one = await appendToChain(empty, draft(0), { id: "e1", created_at: "t1" });
    expect(one.row).toMatchObject({ id: "e1", created_at: "t1", seq: 1, this_hash: GOLDEN_1 });
    expect(one.all).toEqual([one.row]);
    expect(empty).toEqual([]);
    const two = await appendToChain(one.all, draft(1), { id: "e2", created_at: "t2" });
    expect(two.row).toMatchObject({ seq: 2, prev_hash: GOLDEN_1, this_hash: GOLDEN_2 });
    expect(two.all).toHaveLength(2);
    expect(one.all).toHaveLength(1);
  });
});

describe("memoryAuditLog — the reference AuditLog adapter", () => {
  it("appends per-subject chains that export-verify", async () => {
    let n = 0;
    const log = memoryAuditLog({ id: () => `e${++n}`, now: () => "2026-09-26T00:00:00Z" });
    const base = {
      tenantId: "00000000-0000-4000-8000-00000000f001",
      versionId: null,
      fromState: "open",
      toState: "decided",
      actor: { kind: "system" as const, id: null, name: "system:deemed" },
    };
    await log.append(buildAuditEvent({ ...base, subjectId: "s1", action: "deem" }));
    await log.append(buildAuditEvent({ ...base, subjectId: "s2", action: "deem" }));
    const again = await log.append(buildAuditEvent({ ...base, subjectId: "s1", action: "export" }));
    expect(again).toMatchObject({ id: "e3", seq: 2, created_at: "2026-09-26T00:00:00Z" });
    const s1 = await log.list("s1");
    expect(s1.map((r) => r.seq)).toEqual([1, 2]);
    expect(await log.list("nobody")).toEqual([]);
    expect(await verifyChain([...s1, ...(await log.list("s2"))])).toEqual({
      ok: true,
      subjects: 2,
      events: 3,
    });
  });

  it("list returns a copy: a caller cannot edit the stored chain", async () => {
    const log = memoryAuditLog();
    await log.append(
      buildAuditEvent({
        tenantId: "t",
        subjectId: "s",
        versionId: null,
        action: "submit",
        fromState: null,
        toState: "open",
        actor: { kind: "system", id: null, name: "system" },
      }),
    );
    const rows = await log.list("s");
    rows[0].reason = "edited";
    rows.pop();
    expect(await log.list("s")).toMatchObject([{ reason: null }]);
  });
});
