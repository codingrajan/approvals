// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import type { Actor } from "./audit";
import {
  type Decider,
  type SinglePolicy,
  authorize,
  captureNamedExternal,
  singlePolicy,
} from "./identity";
import { type ActionRequest, type MachineDef, type MachineSubject, transition } from "./machine";

// KN-E-001 ruled (b): `single` is ONE decision, made by any one of a named,
// non-empty list of deciders; the first valid decision decides the version.

const asha = { kind: "named_external", email: "asha@client.example" } as const;
const ravi = { kind: "named_external", email: "ravi@client.example" } as const;
const member = { kind: "authenticated", id: "u-1" } as const;

function external(email: string): Actor {
  const r = captureNamedExternal({
    name: email.split("@")[0],
    email,
    ip: "203.0.113.7",
    ua: "t/1",
  });
  if (!r.ok) throw new Error(r.message);
  return r.actor;
}

describe("singlePolicy — construction (KN-E-001 ruling)", () => {
  it("builds `{ kind: 'single', deciders }` from a non-empty list; there is no `decider` field", () => {
    const p = singlePolicy([asha, ravi]);
    expect(p).toEqual({ kind: "single", deciders: [asha, ravi] });
    expect(p).not.toHaveProperty("decider");
  });

  it("refuses an empty list", () => {
    expect(() => singlePolicy([])).toThrow(/at least one decider/);
  });

  it("refuses the same member twice (same user id)", () => {
    expect(() => singlePolicy([member, { kind: "authenticated", id: "u-1" }])).toThrow(/twice/);
  });

  it("refuses the same external decider twice — the email match ignores case", () => {
    expect(() =>
      singlePolicy([asha, { kind: "named_external", email: "Asha@Client.EXAMPLE" }]),
    ).toThrow(/twice/);
  });

  it("a member and an external decider are never duplicates of each other", () => {
    expect(singlePolicy([member, asha]).deciders).toHaveLength(2);
  });

  it("does not keep a reference to the caller's array", () => {
    const list: Decider[] = [asha];
    const p = singlePolicy(list);
    list.push(ravi);
    expect(p.deciders).toEqual([asha]);
  });
});

describe("authorize — any listed decider, nobody else", () => {
  it("a list of one is the original reading", () => {
    const p = singlePolicy([asha]);
    expect(authorize(p, external("ASHA@client.example"))).toBeNull();
    expect(authorize(p, external("ravi@client.example"))).toEqual({
      ok: false,
      code: "not_decider",
      message: "only a decider this policy names may decide this version",
    });
  });

  it("with two listed deciders, either one may decide", () => {
    const p = singlePolicy([asha, ravi]);
    expect(authorize(p, external("asha@client.example"))).toBeNull();
    expect(authorize(p, external("ravi@client.example"))).toBeNull();
    expect(authorize(p, external("junior@client.example"))).toMatchObject({ code: "not_decider" });
  });

  it("a member is matched by user id, never by name or email; a system actor never matches", () => {
    const p = singlePolicy([member, asha]);
    expect(authorize(p, { kind: "authenticated", id: "u-1", name: "A" })).toBeNull();
    expect(
      authorize(p, { kind: "authenticated", id: "u-2", name: "A", email: "asha@client.example" }),
    ).toMatchObject({ code: "not_decider" });
    expect(authorize(p, { kind: "system", id: null, name: "u-1" })).toMatchObject({
      code: "not_decider",
    });
  });

  it("a hand-built empty policy fails closed", () => {
    const empty = { kind: "single", deciders: [] } as unknown as SinglePolicy;
    expect(authorize(empty, external("asha@client.example"))).toMatchObject({
      code: "not_decider",
    });
  });
});

describe("one decision: two listed deciders cannot both decide one version", () => {
  type St = "in_review" | "changes_requested" | "approved" | "rejected";
  type Ac = "approve" | "reject" | "request_changes";
  const DEF: MachineDef<St, Ac, string, never, MachineSubject<St>, ActionRequest<Ac>> = {
    base: {
      in_review: "open",
      changes_requested: "returned",
      approved: "decided",
      rejected: "decided",
    },
    actions: {
      approve: { to: "approved", auditAction: "approve", needsReason: false },
      reject: { to: "rejected", auditAction: "reject", needsReason: true },
      request_changes: { to: "changes_requested", auditAction: "return", needsReason: true },
    },
  };
  const policy = singlePolicy([asha, ravi]);

  /** What a product's act handler does: authenticate against the policy, then run the machine. */
  function act(subject: MachineSubject<St>, actor: Actor, req: ActionRequest<Ac>) {
    return authorize(policy, actor) ?? transition(DEF, subject, req);
  }

  it.each<[Ac, St]>([
    ["approve", "approved"],
    ["reject", "rejected"],
  ])("the first valid decision (%s) decides; the other listed decider is refused", (action, to) => {
    let subject: MachineSubject<St> = { state: "in_review", currentVersionId: "v4" };
    const first = act(subject, external("asha@client.example"), { action, reason: "r" });
    expect(first).toMatchObject({ ok: true, from: "in_review", to, versionId: "v4" });
    if (first.ok) subject = { ...subject, state: first.to };

    // ravi IS a listed decider — authorize passes — and the decided version is still closed
    expect(authorize(policy, external("ravi@client.example"))).toBeNull();
    for (const second of ["approve", "reject", "request_changes"] as const) {
      expect(
        act(subject, external("ravi@client.example"), { action: second, reason: "r" }),
      ).toEqual({
        ok: false,
        code: "decided",
        message: `this version is already ${to}; only a new version reopens it`,
      });
    }
  });

  it("a request for changes is not a decision: the round stays open to either decider", () => {
    let subject: MachineSubject<St> = { state: "in_review", currentVersionId: "v4" };
    const returned = act(subject, external("ravi@client.example"), {
      action: "request_changes",
      reason: "barcode",
    });
    if (!returned.ok) throw new Error(returned.message);
    subject = { ...subject, state: returned.to };
    expect(act(subject, external("asha@client.example"), { action: "approve" })).toMatchObject({
      ok: true,
      to: "approved",
    });
  });
});
