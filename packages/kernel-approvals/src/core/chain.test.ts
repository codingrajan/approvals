// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type ChainAction, type ChainPolicy, evaluateChain } from "./chain";

// The ₹50K spend chain from approvals F2, plus a parallel finance group:
//   step 0: requester's manager (resolved at submit)          — always
//   step 1: finance, parallel group (both must approve)       — amount ≥ 50,000
//   step 2: CFO                                               — amount ≥ 2,00,000
//   step 3: ops lead, with a named delegate                   — always
const CHAIN: ChainPolicy = {
  kind: "chain",
  steps: [
    { seats: [{ approver: "mgr" }] },
    { seats: [{ approver: "fin-a" }, { approver: "fin-b" }], when: { atLeast: 50_000 } },
    { seats: [{ approver: "cfo" }], when: { atLeast: 200_000 } },
    { seats: [{ approver: "ops", delegate: "ops-deputy" }] },
  ],
};

function routeOf(r: ReturnType<typeof evaluateChain>): number[] {
  if (!("status" in r)) throw new Error(r.message);
  return r.route;
}

const approve = (step: number, seat: number, by: string): ChainAction => ({
  kind: "approve",
  step,
  seat,
  by,
});

describe("evaluateChain — thresholds route the chain", () => {
  it("below every guard: only the unguarded steps apply", () => {
    expect(evaluateChain(CHAIN, 10_000, [])).toEqual({
      status: "open",
      step: 0,
      pending: [{ seat: 0, holder: "mgr" }],
      approvedBy: [],
      route: [0, 3],
    });
  });

  it("atLeast is inclusive: exactly 50,000 routes through finance", () => {
    expect(routeOf(evaluateChain(CHAIN, 50_000, []))).toEqual([0, 1, 3]);
    expect(routeOf(evaluateChain(CHAIN, 49_999.99, []))).toEqual([0, 3]);
  });

  it("below is exclusive", () => {
    const banded: ChainPolicy = {
      kind: "chain",
      steps: [
        { seats: [{ approver: "a" }], when: { below: 1000 } },
        { seats: [{ approver: "b" }], when: { atLeast: 1000 } },
      ],
    };
    expect(routeOf(evaluateChain(banded, 999, []))).toEqual([0]);
    expect(routeOf(evaluateChain(banded, 1000, []))).toEqual([1]);
  });

  it("a chain that routes no step for this amount is refused, not silently approved", () => {
    const empty: ChainPolicy = {
      kind: "chain",
      steps: [{ seats: [{ approver: "a" }], when: { atLeast: 10 } }],
    };
    expect(evaluateChain(empty, 5, [])).toEqual({
      ok: false,
      code: "empty_route",
      message: "no step of this chain applies to amount 5",
      at: null,
    });
  });
});

describe("evaluateChain — sequential steps and a parallel group (quorum = all)", () => {
  it("walks ≥3 sequential steps to approved", () => {
    const acts = [
      approve(0, 0, "mgr"),
      approve(1, 0, "fin-a"),
      approve(1, 1, "fin-b"),
      approve(2, 0, "cfo"),
      approve(3, 0, "ops"),
    ];
    expect(evaluateChain(CHAIN, 250_000, acts)).toEqual({
      status: "approved",
      route: [0, 1, 2, 3],
      approvedBy: [
        { step: 0, seat: 0, by: "mgr" },
        { step: 1, seat: 0, by: "fin-a" },
        { step: 1, seat: 1, by: "fin-b" },
        { step: 2, seat: 0, by: "cfo" },
        { step: 3, seat: 0, by: "ops" },
      ],
    });
  });

  it("a parallel group stays open until every seat approves, in any order", () => {
    const one = evaluateChain(CHAIN, 60_000, [approve(0, 0, "mgr"), approve(1, 1, "fin-b")]);
    expect(one).toMatchObject({ status: "open", step: 1, pending: [{ seat: 0, holder: "fin-a" }] });
    const both = evaluateChain(CHAIN, 60_000, [
      approve(0, 0, "mgr"),
      approve(1, 1, "fin-b"),
      approve(1, 0, "fin-a"),
    ]);
    expect(both).toMatchObject({ status: "open", step: 3 });
  });

  it("a rejection at any step, by any seat of a group, is terminal for the version", () => {
    expect(
      evaluateChain(CHAIN, 60_000, [
        approve(0, 0, "mgr"),
        approve(1, 0, "fin-a"),
        { kind: "reject", step: 1, seat: 1, by: "fin-b" },
      ]),
    ).toEqual({ status: "rejected", step: 1, seat: 1, by: "fin-b", route: [0, 1, 3] });
  });
});

describe("evaluateChain — illegal acts are refused at their index", () => {
  it("acting on a step that is not open", () => {
    expect(evaluateChain(CHAIN, 60_000, [approve(1, 0, "fin-a")])).toEqual({
      ok: false,
      code: "wrong_step",
      message: "step 1 is not open (step 0 is)",
      at: 0,
    });
  });

  it("acting on a step the amount skipped", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [approve(0, 0, "mgr"), approve(1, 0, "fin-a")]),
    ).toMatchObject({
      code: "wrong_step",
      at: 1,
    });
  });

  it("acting on a seat you do not hold", () => {
    expect(evaluateChain(CHAIN, 10_000, [approve(0, 0, "fin-a")])).toEqual({
      ok: false,
      code: "not_holder",
      message: "fin-a does not hold step 0 seat 0 (mgr does)",
      at: 0,
    });
  });

  it("an unknown seat", () => {
    expect(evaluateChain(CHAIN, 10_000, [approve(0, 3, "mgr")])).toMatchObject({
      code: "unknown_seat",
      at: 0,
    });
  });

  it("acting twice on one seat (the step_actions uniqueness)", () => {
    expect(
      evaluateChain(CHAIN, 60_000, [
        approve(0, 0, "mgr"),
        approve(1, 0, "fin-a"),
        approve(1, 0, "fin-a"),
      ]),
    ).toMatchObject({ code: "already_acted", at: 2 });
  });

  it("acting after the outcome", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [
        { kind: "reject", step: 0, seat: 0, by: "mgr" },
        approve(3, 0, "ops"),
      ]),
    ).toMatchObject({ code: "decided", at: 1 });
  });
});

describe("evaluateChain — delegation is a seat reassignment, never a state", () => {
  it("the holder delegates; the delegate approves; the step's state never changed", () => {
    const acts: ChainAction[] = [
      approve(0, 0, "mgr"),
      { kind: "delegate", step: 3, seat: 0, by: "ops", to: "ops-2" },
    ];
    expect(evaluateChain(CHAIN, 10_000, acts)).toEqual({
      status: "open",
      step: 3,
      pending: [{ seat: 0, holder: "ops-2" }],
      approvedBy: [{ step: 0, seat: 0, by: "mgr" }],
      route: [0, 3],
    });
    expect(evaluateChain(CHAIN, 10_000, [...acts, approve(3, 0, "ops-2")])).toMatchObject({
      status: "approved",
    });
  });

  it("after delegating, the former holder can no longer act", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [
        approve(0, 0, "mgr"),
        { kind: "delegate", step: 3, seat: 0, by: "ops", to: "ops-2" },
        approve(3, 0, "ops"),
      ]),
    ).toMatchObject({ code: "not_holder", at: 2 });
  });

  it("a delegation without a target goes to the seat's named delegate", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [
        approve(0, 0, "mgr"),
        { kind: "delegate", step: 3, seat: 0, by: "ops" },
      ]),
    ).toMatchObject({ pending: [{ seat: 0, holder: "ops-deputy" }] });
  });

  it("a delegation with no target and no named delegate is refused", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [{ kind: "delegate", step: 0, seat: 0, by: "mgr" }]),
    ).toMatchObject({ code: "no_delegate", at: 0 });
  });

  it("delegating to yourself, or into a seat of the same group, is refused (quorum would shrink)", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [{ kind: "delegate", step: 0, seat: 0, by: "mgr", to: "mgr" }]),
    ).toMatchObject({ code: "delegate_collision", at: 0 });
    expect(
      evaluateChain(CHAIN, 60_000, [
        approve(0, 0, "mgr"),
        { kind: "delegate", step: 1, seat: 0, by: "fin-a", to: "fin-b" },
      ]),
    ).toMatchObject({ code: "delegate_collision", at: 1 });
  });

  it("a delegated seat can be delegated onward; a seat that has acted cannot be delegated", () => {
    expect(
      evaluateChain(CHAIN, 10_000, [
        approve(0, 0, "mgr"),
        { kind: "delegate", step: 3, seat: 0, by: "ops", to: "ops-2" },
        { kind: "delegate", step: 3, seat: 0, by: "ops-2", to: "ops-3" },
      ]),
    ).toMatchObject({ pending: [{ seat: 0, holder: "ops-3" }] });
    expect(
      evaluateChain(CHAIN, 60_000, [
        approve(0, 0, "mgr"),
        approve(1, 0, "fin-a"),
        { kind: "delegate", step: 1, seat: 0, by: "fin-a", to: "x" },
      ]),
    ).toMatchObject({ code: "already_acted", at: 2 });
  });
});

// ---------------------------------------------------------------------------
// Property: the evaluator is a pure function of (chain snapshot, actions).
// Seeded generator (mulberry32) — no dependency, reproducible failures.
// ---------------------------------------------------------------------------

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

function randomCase(seed: number): { policy: ChainPolicy; amount: number; actions: ChainAction[] } {
  const r = rng(seed);
  const people = ["p0", "p1", "p2", "p3", "p4", "p5", "p6"];
  const pick = () => people[Math.floor(r() * people.length)];
  const steps = Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
    seats: Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({
      approver: pick(),
      ...(r() < 0.3 ? { delegate: pick() } : {}),
    })),
    ...(r() < 0.4 ? { when: { atLeast: Math.floor(r() * 100) } } : {}),
  }));
  const actions: ChainAction[] = Array.from({ length: Math.floor(r() * 8) }, () => {
    const step = Math.floor(r() * steps.length);
    const seat = Math.floor(r() * 3);
    const k = r();
    if (k < 0.6) return { kind: "approve", step, seat, by: pick() };
    if (k < 0.75) return { kind: "reject", step, seat, by: pick() };
    return { kind: "delegate", step, seat, by: pick(), ...(r() < 0.5 ? { to: pick() } : {}) };
  });
  return { policy: { kind: "chain", steps }, amount: Math.floor(r() * 120), actions };
}

describe("property — evaluateChain is a pure function of (snapshot, actions)", () => {
  it("same inputs → same output, frozen inputs never written, over 2000 seeded cases", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const c = randomCase(seed);
      const a = evaluateChain(c.policy, c.amount, c.actions);
      const frozen = deepFreeze(structuredClone(c));
      const b = evaluateChain(frozen.policy, frozen.amount, frozen.actions);
      expect(b, `seed ${seed}`).toEqual(a);
    }
  });

  it("a refusal at index i is independent of the actions after i", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const c = randomCase(seed);
      const r = evaluateChain(c.policy, c.amount, c.actions);
      if ("ok" in r && r.at !== null) {
        const prefix = evaluateChain(c.policy, c.amount, c.actions.slice(0, r.at + 1));
        expect(prefix, `seed ${seed}`).toEqual(r);
      }
    }
  });

  it("approved means every routed seat's final holder approved, exactly once", () => {
    let approvedCases = 0;
    for (let seed = 1; seed <= 4000; seed++) {
      const c = randomCase(seed);
      // make approvals likely: act, in order, as each current holder
      let actions: ChainAction[] = [];
      for (let guard = 0; guard < 20; guard++) {
        const r = evaluateChain(c.policy, c.amount, actions);
        if (!("status" in r) || r.status !== "open") break;
        const p = r.pending[0];
        actions = [...actions, { kind: "approve", step: r.step, seat: p.seat, by: p.holder }];
      }
      const r = evaluateChain(c.policy, c.amount, actions);
      if ("status" in r && r.status === "approved") {
        approvedCases++;
        const routedSeats = r.route.reduce((n, s) => n + c.policy.steps[s].seats.length, 0);
        expect(r.approvedBy.length, `seed ${seed}`).toBe(routedSeats);
        expect(new Set(r.approvedBy.map((x) => `${x.step}/${x.seat}`)).size).toBe(routedSeats);
      }
    }
    expect(approvedCases).toBeGreaterThan(1000);
  });
});
