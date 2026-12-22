// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { A, GOLDEN_1, GOLDEN_2, S, T, V, golden } from "../golden.testkit";
import { buildAuditEvent, canonicalString, inetText, jsonbText, sealEvent } from "./audit";

// Moved from apps/ims-desk/src/kernel/audit.test.ts at K1 (the copy there stays,
// unedited, and now runs through ims-desk's re-export shim).

describe("jsonbText — Postgres jsonb::text, byte for byte", () => {
  it("orders keys by length then bytes, with ', ' and ': ' separators", () => {
    // observed on the probe cluster:
    // '{"b":1,"aa":"x\"q\n","c":[1,{"z":null,"y":true}],"a":{}}'::jsonb::text
    expect(jsonbText({ b: 1, aa: 'x"q\n\u0001', c: [1, { z: null, y: true }], a: {} })).toBe(
      '{"a": {}, "b": 1, "c": [1, {"y": true, "z": null}], "aa": "x\\"q\\n\\u0001"}',
    );
  });

  it("empty containers", () => {
    expect(jsonbText({})).toBe("{}");
    expect(jsonbText([])).toBe("[]");
  });

  it("a JS number cannot carry numeric scale — 2.50 renders 2.5", () => {
    expect(jsonbText({ n: 2.5 })).toBe('{"n": 2.5}');
  });

  it("a non-finite number is refused (jsonb cannot hold it)", () => {
    expect(() => jsonbText({ n: Number.NaN })).toThrow(/non-finite/);
  });
});

describe("canonicalString — meta exported as raw jsonb text is used verbatim", () => {
  it("keeps numeric scale a JSON.parse would lose", () => {
    const [, e2] = golden();
    expect(canonicalString({ ...e2, meta: '{"n": 2.50}' })).toContain('|{"n": 2.50}|');
  });
});

describe("inetText — Postgres inet::text", () => {
  it("adds the host mask a bare address renders with", () => {
    expect(inetText("10.0.0.1")).toBe("10.0.0.1/32");
    expect(inetText("::1")).toBe("::1/128");
    expect(inetText("10.0.0.0/8")).toBe("10.0.0.0/8");
    expect(inetText(null)).toBe("");
  });
});

describe("the seal contract (canonical string + sha256)", () => {
  it("reproduces the Postgres seal on the golden vector", async () => {
    const [e1, e2] = golden();
    expect(await sealEvent(e1, null)).toMatchObject({
      seq: 1,
      prev_hash: "genesis",
      this_hash: GOLDEN_1,
    });
    expect(await sealEvent(e2, { seq: 1, this_hash: GOLDEN_1 })).toMatchObject({
      seq: 2,
      prev_hash: GOLDEN_1,
      this_hash: GOLDEN_2,
    });
  });

  it("canonical string is pipe-joined in the trigger's column order", () => {
    const [, e2] = golden();
    expect(canonicalString(e2)).toBe(
      [T, S, V, "2", "approve", "pending", "accepted", "authenticated", A]
        .concat(["admin@probe.invalid", "", "", "", "", "", "{}", GOLDEN_1])
        .join("|"),
    );
  });

  it("any seq / hash on the input is discarded, as the trigger discards it", async () => {
    const [e1] = golden();
    const forged = { ...e1, seq: 9, prev_hash: "x", this_hash: "y" };
    expect(await sealEvent(forged, null)).toMatchObject({ seq: 1, this_hash: GOLDEN_1 });
  });
});

describe("buildAuditEvent — client-side draft, never a hash", () => {
  it("snapshots the actor and carries no seq/prev_hash/this_hash", () => {
    const d = buildAuditEvent({
      tenantId: T,
      subjectId: S,
      versionId: V,
      action: "reject",
      fromState: "open",
      toState: "rejected",
      actor: { kind: "authenticated", id: A, name: "admin@probe.invalid" },
      reason: "duplicate",
    });
    expect(d).toEqual({
      tenant_id: T,
      subject_id: S,
      version_id: V,
      action: "reject",
      from_state: "open",
      to_state: "rejected",
      actor_kind: "authenticated",
      actor_id: A,
      actor_name: "admin@probe.invalid",
      actor_email: null,
      actor_ip: null,
      actor_ua: null,
      reason: "duplicate",
      content_hash: null,
      meta: {},
    });
    expect(d).not.toHaveProperty("this_hash");
  });
});
