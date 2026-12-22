// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The `chain` decision policy's evaluator (docs/shared/kernel-approvals.md
 * §3): ordered steps, each one approver or a parallel group with quorum =
 * all, an optional amount-threshold guard per step, and per-step
 * delegation — an audit event and a seat reassignment, never a state.
 *
 * Pure: given the chain snapshot, the amount and the acts recorded so far,
 * it returns where the chain stands, or the first act that was not legal.
 * No I/O, no clock, nothing mutated — which is what lets wholesalelists
 * import it without the rest of the schema (§3, §6 layer 1). Who a seat
 * is (a "requester's manager" resolved at submit, an FX-converted amount)
 * is settled by the product before the snapshot is taken.
 */
import type { Violation } from "./machine";

export interface Seat {
  approver: string;
  /** The named delegate a target-less `delegate` act routes to (approvals' OOO delegate). */
  delegate?: string;
}

export interface ChainStep {
  /** One seat = one approver; several = a parallel group, every seat must approve. */
  seats: Seat[];
  /** Amount guard: the step applies when atLeast ≤ amount < below (either bound optional). */
  when?: { atLeast?: number; below?: number };
}

export interface ChainPolicy {
  kind: "chain";
  steps: ChainStep[];
}

export type ChainAction =
  | { kind: "approve" | "reject"; step: number; seat: number; by: string }
  | { kind: "delegate"; step: number; seat: number; by: string; to?: string };

export interface Approval {
  step: number;
  seat: number;
  by: string;
}

export type ChainState =
  | {
      status: "open";
      step: number;
      pending: Array<{ seat: number; holder: string }>;
      approvedBy: Approval[];
      route: number[];
    }
  | { status: "approved"; route: number[]; approvedBy: Approval[] }
  | { status: "rejected"; step: number; seat: number; by: string; route: number[] };

export type ChainViolationCode =
  | "empty_route"
  | "decided"
  | "wrong_step"
  | "unknown_seat"
  | "already_acted"
  | "not_holder"
  | "no_delegate"
  | "delegate_collision";

/** A refusal names the index of the first illegal act (null when the chain itself cannot run). */
export type ChainRefusal = Violation<ChainViolationCode> & { at: number | null };

function applies(step: ChainStep, amount: number): boolean {
  const w = step.when;
  if (!w) return true;
  return (
    (w.atLeast === undefined || amount >= w.atLeast) && (w.below === undefined || amount < w.below)
  );
}

export function evaluateChain(
  policy: ChainPolicy,
  amount: number,
  actions: readonly ChainAction[],
): ChainState | ChainRefusal {
  if (!Number.isFinite(amount)) throw new Error("a chain is evaluated against a finite amount");
  const refuse = (code: ChainViolationCode, message: string, at: number | null): ChainRefusal => ({
    ok: false,
    code,
    message,
    at,
  });

  const route = policy.steps.flatMap((s, i) => (applies(s, amount) ? [i] : []));
  if (route.length === 0) {
    return refuse("empty_route", `no step of this chain applies to amount ${amount}`, null);
  }

  // Working state, local to this call: current seat holders and acted seats of the open step.
  let cursor = 0;
  let holders = policy.steps[route[0]].seats.map((s) => s.approver);
  let acted = new Set<number>();
  const approvedBy: Approval[] = [];
  let rejected: Extract<ChainState, { status: "rejected" }> | null = null;

  for (const [i, a] of actions.entries()) {
    if (rejected || cursor === route.length) {
      return refuse("decided", `the chain is already ${rejected ? "rejected" : "approved"}`, i);
    }
    const open = route[cursor];
    if (a.step !== open)
      return refuse("wrong_step", `step ${a.step} is not open (step ${open} is)`, i);
    const seats = policy.steps[open].seats;
    if (!Number.isInteger(a.seat) || a.seat < 0 || a.seat >= seats.length) {
      return refuse("unknown_seat", `step ${open} has no seat ${a.seat}`, i);
    }
    if (acted.has(a.seat)) {
      return refuse("already_acted", `step ${open} seat ${a.seat} has already approved`, i);
    }
    const holder = holders[a.seat];
    if (a.by !== holder) {
      return refuse(
        "not_holder",
        `${a.by} does not hold step ${open} seat ${a.seat} (${holder} does)`,
        i,
      );
    }

    if (a.kind === "delegate") {
      const to = a.to ?? seats[a.seat].delegate;
      if (!to) {
        return refuse("no_delegate", `step ${open} seat ${a.seat} has no named delegate`, i);
      }
      if (holders.includes(to)) {
        return refuse("delegate_collision", `${to} already holds a seat in step ${open}`, i);
      }
      holders = holders.map((h, s) => (s === a.seat ? to : h));
    } else if (a.kind === "reject") {
      rejected = { status: "rejected", step: open, seat: a.seat, by: a.by, route };
    } else {
      acted = new Set(acted).add(a.seat);
      approvedBy.push({ step: open, seat: a.seat, by: a.by });
      if (acted.size === seats.length) {
        cursor++;
        if (cursor < route.length) {
          holders = policy.steps[route[cursor]].seats.map((s) => s.approver);
          acted = new Set();
        }
      }
    }
  }

  if (rejected) return rejected;
  if (cursor === route.length) return { status: "approved", route, approvedBy };
  return {
    status: "open",
    step: route[cursor],
    pending: holders.flatMap((holder, seat) => (acted.has(seat) ? [] : [{ seat, holder }])),
    approvedBy,
    route,
  };
}
