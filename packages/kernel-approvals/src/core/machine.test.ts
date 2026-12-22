// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  type ActionRequest,
  type MachineDef,
  type MachineSubject,
  type VersionBase,
  deem,
  supersede,
  transition,
} from "./machine";

// The base machine (kernel §3) over a minimal product definition. ims-desk's
// own override suite (apps/ims-desk/src/kernel/machine.test.ts) runs, unedited,
// against its definition built on this machine.

type St = "open" | "changes" | "approved" | "rejected";
type Ac = "approve" | "reject" | "return";
type Code = "held" | "too_big";

interface Doc extends MachineSubject<St> {
  held: boolean;
  amount: number;
}

interface Req extends ActionRequest<Ac> {
  limit?: number;
}

const DEF: MachineDef<St, Ac, "approve" | "reject" | "return" | "deem", Code, Doc, Req> = {
  base: { open: "open", changes: "returned", approved: "decided", rejected: "decided" },
  actions: {
    approve: { to: "approved", auditAction: "approve", needsReason: false },
    reject: { to: "rejected", auditAction: "reject", needsReason: true },
    return: { to: "changes", auditAction: "return", needsReason: true },
  },
  deem: { to: "approved", auditAction: "deem" },
  gate: (s, action) =>
    s.held ? { ok: false, code: "held", message: action ? "held" : "held, not deemed" } : null,
  guard: (s, req) =>
    req.limit !== undefined && s.amount > req.limit
      ? { ok: false, code: "too_big", message: "over the limit" }
      : null,
};

function doc(over: Partial<Doc> = {}): Doc {
  return { state: "open", currentVersionId: "v1", held: false, amount: 10, ...over };
}

describe("transition — base machine", () => {
  it.each<[Ac, St, string]>([
    ["approve", "approved", "approve"],
    ["reject", "rejected", "reject"],
    ["return", "changes", "return"],
  ])("open --%s--> %s, audited as %s", (action, to, auditAction) => {
    expect(transition(DEF, doc(), { action, reason: "why" })).toEqual({
      ok: true,
      from: "open",
      to,
      auditAction,
      versionId: "v1",
      reason: "why",
    });
  });

  it("returned is non-terminal", () => {
    expect(transition(DEF, doc({ state: "changes" }), { action: "approve" })).toMatchObject({
      ok: true,
      from: "changes",
      to: "approved",
    });
  });

  it.each<St>(["approved", "rejected"])(
    "%s maps to DECIDED: every action is refused — only a new version reopens (D-031)",
    (state) => {
      for (const action of ["approve", "reject", "return"] as const) {
        expect(transition(DEF, doc({ state }), { action, reason: "r" })).toEqual({
          ok: false,
          code: "decided",
          message: `this version is already ${state}; only a new version reopens it`,
        });
      }
    },
  );

  it("an unknown action is refused, including inherited object keys", () => {
    for (const action of ["delete", "toString", "__proto__"]) {
      expect(transition(DEF, doc(), { action: action as Ac })).toEqual({
        ok: false,
        code: "unknown_action",
        message: `unknown action "${action}"`,
      });
    }
  });

  it("a reason is required where the action says so; blank and whitespace are refused", () => {
    for (const reason of [undefined, null, "", "   "]) {
      expect(transition(DEF, doc(), { action: "reject", reason })).toEqual({
        ok: false,
        code: "reason_required",
        message: "a reason is required to reject",
      });
    }
  });

  it("the reason is trimmed; an action that needs none records null when none is given", () => {
    expect(transition(DEF, doc(), { action: "return", reason: "  later  " })).toMatchObject({
      reason: "later",
    });
    expect(transition(DEF, doc(), { action: "approve" })).toMatchObject({ reason: null });
  });

  it("order: decided, then the product gate, then the reason, then the product guard", () => {
    // decided wins over the gate
    expect(
      transition(DEF, doc({ state: "approved", held: true }), { action: "reject" }),
    ).toMatchObject({
      code: "decided",
    });
    // the gate wins over a missing reason
    expect(transition(DEF, doc({ held: true }), { action: "reject" })).toMatchObject({
      code: "held",
      message: "held",
    });
    // a missing reason wins over the guard
    expect(transition(DEF, doc({ amount: 99 }), { action: "reject", limit: 50 })).toMatchObject({
      code: "reason_required",
    });
    expect(
      transition(DEF, doc({ amount: 99 }), { action: "reject", reason: "r", limit: 50 }),
    ).toMatchObject({ code: "too_big" });
  });

  it("a definition without hooks is the bare base machine", () => {
    const bare: MachineDef<St, Ac, string, never, MachineSubject<St>, ActionRequest<Ac>> = {
      base: DEF.base,
      actions: DEF.actions,
    };
    expect(
      transition(bare, { state: "open", currentVersionId: "v1" }, { action: "approve" }),
    ).toMatchObject({
      ok: true,
      to: "approved",
    });
  });
});

describe("deem — the kernel performs the transition itself (kernel §3 clocks)", () => {
  it("open and returned subjects are deemed", () => {
    for (const state of ["open", "changes"] as const) {
      expect(deem(DEF, doc({ state }))).toEqual({
        ok: true,
        from: state,
        to: "approved",
        auditAction: "deem",
        versionId: "v1",
        reason: null,
      });
    }
  });

  it("decided subjects are untouched", () => {
    expect(deem(DEF, doc({ state: "rejected" }))).toEqual({
      ok: false,
      code: "decided",
      message: "already rejected",
    });
  });

  it("the product gate is asked with no action", () => {
    expect(deem(DEF, doc({ held: true }))).toMatchObject({
      code: "held",
      message: "held, not deemed",
    });
  });

  it("a definition with no deemed clock cannot be deemed", () => {
    const { deem: _none, ...noClock } = DEF;
    expect(() => deem(noClock, doc())).toThrow(/no deemed clock/);
  });
});

describe("supersede — the D-031 amendment writer", () => {
  interface Ver extends VersionBase {
    subjectId: string;
    source: string | null;
  }
  const v1: Ver = {
    id: "v1",
    seq: 1,
    supersedesVersionId: null,
    contentHash: "aaa",
    subjectId: "doc-1",
    source: "batch-1",
  };

  it("unchanged content is idempotent: no new version", () => {
    expect(supersede(v1, { id: "v2", contentHash: "aaa", source: "batch-2" })).toEqual({
      changed: false,
    });
  });

  it("changed content mints seq+1 pointing at the current version, which is never mutated", () => {
    const current = structuredClone(v1);
    const r = supersede(current, { id: "v2", contentHash: "bbb", source: "batch-2" });
    expect(r).toEqual({
      changed: true,
      version: {
        id: "v2",
        seq: 2,
        supersedesVersionId: "v1",
        contentHash: "bbb",
        subjectId: "doc-1",
        source: "batch-2",
      },
    });
    expect(current).toEqual(v1);
    expect(r.changed && r.version).not.toBe(current);
  });

  it("a frozen (decided) version supersedes without a write to it", () => {
    const frozen = Object.freeze({ ...v1 });
    expect(() => supersede(frozen, { id: "v2", contentHash: "ccc" })).not.toThrow();
    expect(frozen).toEqual(v1);
  });
});
