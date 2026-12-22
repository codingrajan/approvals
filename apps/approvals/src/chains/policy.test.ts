// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type ChainAction, evaluateChain } from "@newideas/kernel-approvals/chain";
import { describe, expect, it } from "vitest";
import { toKernelPolicy } from "./policy";
import { MATRIX, P } from "./testkit";

// The requester's manager resolves to R. Sharma (S6 passes resolveRequesterManager).
const resolve = (seat: { kind: string; person_id?: string }) =>
  seat.kind === "requester_manager" ? P.rsharma : (seat.person_id ?? null);
const policy = toKernelPolicy(MATRIX, resolve);

const approve = (step: number, seat: number, by: string): ChainAction => ({
  kind: "approve",
  step,
  seat,
  by,
});

describe("toKernelPolicy — bands compiled to guarded kernel steps", () => {
  it("flattens the bands in order, each step carrying its band as the guard", () => {
    expect(policy.kind).toBe("chain");
    expect(policy.steps.map((s) => s.when)).toEqual([
      { below: 25000 },
      { atLeast: 25000, below: 500000 },
      { atLeast: 25000, below: 500000 },
      { atLeast: 500000 },
      { atLeast: 500000 },
      { atLeast: 500000 },
    ]);
    expect(policy.steps[1].seats).toEqual([{ approver: P.rsharma, delegate: P.srao }]);
    expect(policy.steps[2].seats).toEqual([{ approver: P.averma }, { approver: P.nbhat }]);
  });

  it("refuses a seat it cannot resolve rather than seating nobody", () => {
    expect(() => toKernelPolicy(MATRIX, () => null)).toThrow(/unresolved seat/);
  });
});

describe("the three-route matrix through the kernel evaluator (imported, never re-implemented)", () => {
  it("routes by amount, bounds inclusive below and exclusive above", () => {
    const route = (amount: number) => {
      const s = evaluateChain(policy, amount, []);
      return "route" in s ? s.route : s;
    };
    expect(route(0)).toEqual([0]);
    expect(route(24999.99)).toEqual([0]);
    expect(route(25000)).toEqual([1, 2]);
    expect(route(499999.99)).toEqual([1, 2]);
    expect(route(500000)).toEqual([3, 4, 5]);
  });

  it("decides the ₹1,00,000 band: manager, then Finance AND Legal", () => {
    const acts = [approve(1, 0, P.rsharma), approve(2, 0, P.averma)];
    const midway = evaluateChain(policy, 100000, acts);
    expect(midway).toMatchObject({
      status: "open",
      step: 2,
      pending: [{ seat: 1, holder: P.nbhat }],
    });
    const done = evaluateChain(policy, 100000, [...acts, approve(2, 1, P.nbhat)]);
    expect(done).toMatchObject({ status: "approved", route: [1, 2] });
  });

  it("routes the Delegate act to the seat's named delegate", () => {
    const s = evaluateChain(policy, 100000, [
      { kind: "delegate", step: 1, seat: 0, by: P.rsharma },
      approve(1, 0, P.srao),
    ]);
    expect(s).toMatchObject({ status: "open", step: 2 });
  });

  it("gives the ₹5,00,000 band its CFO step", () => {
    const s = evaluateChain(policy, 600000, [
      approve(3, 0, P.rsharma),
      approve(4, 0, P.averma),
      approve(4, 1, P.pnair),
    ]);
    expect(s).toMatchObject({
      status: "open",
      step: 5,
      pending: [{ seat: 0, holder: P.vkrishnan }],
    });
  });
});
