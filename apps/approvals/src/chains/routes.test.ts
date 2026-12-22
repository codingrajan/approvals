// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type Band, validateRoutes } from "./routes";
import { MATRIX, P, PEOPLE, ctx, person, rm } from "./testkit";

const codes = (routes: unknown, c = ctx) =>
  validateRoutes(routes, c).findings.map((f) => `${f.severity}:${f.code}`);
const errors = (routes: unknown, c = ctx) => codes(routes, c).filter((x) => x.startsWith("error:"));
const clone = (): Band[] => structuredClone(MATRIX);

describe("validateRoutes — the mockup's three-route matrix", () => {
  it("builds: no errors; the CFO's self edge warns, since a manager step is seated", () => {
    const r = validateRoutes(MATRIX, ctx);
    expect(r.ok).toBe(true);
    expect(codes(MATRIX)).toEqual(["warning:self_manager"]);
    expect(r.findings[0]).toMatchObject({ personId: P.vkrishnan });
  });
});

describe("structure — bands partition [0, ∞) in order", () => {
  it("refuses a non-list, and a list with no bands", () => {
    expect(errors(null)).toEqual(["error:not_an_array"]);
    expect(errors([])).toEqual(["error:no_bands"]);
  });

  it("finds a gap and an overlap between neighbouring bands", () => {
    const gap = clone();
    gap[1].at_least = 30000;
    expect(errors(gap)).toEqual(["error:bands_gap"]);
    const overlap = clone();
    overlap[2].at_least = 400000;
    expect(errors(overlap)).toEqual(["error:bands_overlap"]);
  });

  it("needs the first band to start at zero and the last to be open-ended", () => {
    const start = clone();
    start[0].at_least = 100;
    expect(errors(start)).toEqual(["error:bands_start"]);
    const end = clone();
    end[2].below = 10000000;
    expect(errors(end)).toEqual(["error:bands_end"]);
  });

  it("refuses thresholds that are not finite and positive, or a band that ends before it starts", () => {
    const bad = clone();
    bad[0].below = -1;
    bad[1].at_least = -1;
    expect(errors(bad)).toContain("error:bad_threshold");
    expect(errors([{ at_least: 5, below: 5, steps: [{ seats: [rm] }] }])).toContain(
      "error:bad_threshold",
    );
  });

  it("allows one unbounded band; a template with no amount field allows nothing else", () => {
    const one = [{ steps: [{ seats: [rm] }] }];
    expect(errors(one, { ...ctx, hasAmountField: false })).toEqual([]);
    expect(errors(MATRIX, { ...ctx, hasAmountField: false })).toEqual(["error:bands_need_amount"]);
  });

  it("keeps an emptied band and says so, rather than dropping it (A3b)", () => {
    const empty = clone();
    empty[1].steps = [];
    expect(errors(empty)).toEqual(["error:band_no_steps"]);
    const noSeat = clone();
    noSeat[2].steps[1].seats = [];
    expect(errors(noSeat)).toEqual(["error:step_no_seats"]);
  });

  it("refuses an unknown seat target and a person seated twice in one step", () => {
    const bad = clone();
    (bad[0].steps[0].seats[0] as { target: unknown }).target = { kind: "team" };
    expect(errors(bad)).toEqual(["error:bad_seat"]);
    const twice = clone();
    twice[1].steps[1].seats = [person(P.averma), person(P.averma)];
    expect(errors(twice)).toEqual(["error:duplicate_seat"]);
    const twoManagers = [{ steps: [{ seats: [rm, rm] }] }];
    expect(errors(twoManagers)).toEqual(["error:duplicate_seat"]);
  });

  it("refuses people it does not know, as seats or delegates", () => {
    const ghost = clone();
    ghost[2].steps[2].seats = [person("p-ghost")];
    expect(errors(ghost)).toEqual(["error:unknown_person"]);
    const ghostDelegate = clone();
    ghostDelegate[1].steps[0].seats[0].delegate_person_id = "p-ghost";
    expect(errors(ghostDelegate)).toEqual(["error:unknown_person"]);
  });
});

describe("D-028 static half (AP-D-012)", () => {
  it("blocks the fallback seated on a band — the mockup's one finding", () => {
    const seated = clone();
    seated[0].steps.push({ seats: [person(P.kiyer)] });
    expect(errors(seated)).toEqual(["error:fallback_seated"]);
  });

  it("blocks the fallback named as a delegate", () => {
    const asDelegate = clone();
    asDelegate[1].steps[0].seats[0].delegate_person_id = P.kiyer;
    expect(errors(asDelegate)).toEqual(["error:fallback_seated"]);
  });

  it("blocks a delegate who is their own seat's approver", () => {
    const self = clone();
    self[2].steps[2].seats = [{ ...person(P.vkrishnan), delegate_person_id: P.vkrishnan }];
    expect(errors(self)).toEqual(["error:delegate_is_approver"]);
  });

  it("blocks a delegate already seated in the same step (the kernel's delegate_collision)", () => {
    const collide = clone();
    collide[1].steps[1].seats[0].delegate_person_id = P.nbhat;
    expect(errors(collide)).toEqual(["error:delegate_collision"]);
  });

  it("warns when a delegate holds another seat on the same band (could decide twice)", () => {
    const twice = clone();
    twice[2].steps[1].seats[0].delegate_person_id = P.vkrishnan;
    expect(codes(twice)).toContain("warning:delegate_decides_twice");
    expect(errors(twice)).toEqual([]);
  });

  it("lists members with no manager as information when a manager step is seated", () => {
    const people = [...PEOPLE, { id: "p-new", manager_person_id: null }];
    expect(codes(MATRIX, { ...ctx, people })).toContain("info:no_manager");
  });

  it("makes a missing fallback an error once someone would need it", () => {
    const people = [...PEOPLE, { id: "p-new", manager_person_id: null }];
    expect(errors(MATRIX, { ...ctx, people, fallbackPersonId: null })).toEqual([
      "error:fallback_unset",
    ]);
    expect(errors(MATRIX, { ...ctx, fallbackPersonId: "p-ghost" })).toEqual([
      "error:fallback_unknown",
    ]);
  });

  it("reads nothing from the manager map when no manager step is seated", () => {
    const peopleOnly = [{ steps: [{ seats: [person(P.averma)] }] }];
    expect(codes(peopleOnly, { ...ctx, hasAmountField: false })).toEqual([]);
  });

  it("locates each finding by band, step and seat", () => {
    const seated = clone();
    seated[0].steps.push({ seats: [person(P.kiyer)] });
    expect(validateRoutes(seated, ctx).findings[0]).toMatchObject({
      severity: "error",
      code: "fallback_seated",
      band: 0,
      step: 1,
      seat: 0,
      personId: P.kiyer,
    });
  });
});
