// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  addSeat,
  addStep,
  groupWithNext,
  moveStep,
  removeSeat,
  removeStep,
  ungroup,
} from "./mutations";
import { validateRoutes } from "./routes";
import { MATRIX, P, ctx, person, rm } from "./testkit";

// 02 §5 A3b: every structural change is a row-level operation on the list —
// never a canvas gesture — and every one edits a draft value, never in place.
const frozen = structuredClone(MATRIX);
const seatsOf = (routes: typeof MATRIX, band: number) =>
  routes[band].steps.map((s) =>
    s.seats.map((x) => (x.target.kind === "person" ? x.target.person_id : "manager")),
  );

describe("chain mutations (A3b)", () => {
  it("add step: at the end, or above/below a row, arriving empty (and so invalid until seated)", () => {
    const end = addStep(MATRIX, 0);
    expect(seatsOf(end, 0)).toEqual([["manager"], []]);
    const above = addStep(MATRIX, 2, 1);
    expect(seatsOf(above, 2)).toEqual([["manager"], [], [P.averma, P.pnair], [P.vkrishnan]]);
    expect(validateRoutes(end, ctx).findings.map((f) => f.code)).toContain("step_no_seats");
  });

  it("remove step: removing a band's last step keeps the band, now invalid — never silently deleted", () => {
    const r = removeStep(MATRIX, 0, 0);
    expect(r).toHaveLength(3);
    expect(r[0].steps).toEqual([]);
    expect(validateRoutes(r, ctx).findings.map((f) => f.code)).toContain("band_no_steps");
  });

  it("move up/down: renumbers and touches nothing else; no-op at the ends", () => {
    const down = moveStep(MATRIX, 2, 0, "down");
    expect(seatsOf(down, 2)).toEqual([[P.averma, P.pnair], ["manager"], [P.vkrishnan]]);
    expect(down[0]).toEqual(MATRIX[0]);
    expect(down[1]).toEqual(MATRIX[1]);
    expect(moveStep(MATRIX, 2, 0, "up")).toEqual(MATRIX);
    expect(moveStep(MATRIX, 2, 2, "down")).toEqual(MATRIX);
  });

  it("group adjacent steps into one all-must-approve step; ungroup splits in listed order", () => {
    const grouped = groupWithNext(MATRIX, 2, 1);
    expect(seatsOf(grouped, 2)).toEqual([["manager"], [P.averma, P.pnair, P.vkrishnan]]);
    const back = ungroup(grouped, 2, 1);
    expect(seatsOf(back, 2)).toEqual([["manager"], [P.averma], [P.pnair], [P.vkrishnan]]);
    expect(groupWithNext(MATRIX, 2, 2)).toEqual(MATRIX);
  });

  it("add/remove a seat in a group; a group reduced to one seat is simply a step", () => {
    const added = addSeat(MATRIX, 1, 1, person(P.pnair));
    expect(seatsOf(added, 1)[1]).toEqual([P.averma, P.nbhat, P.pnair]);
    const removed = removeSeat(MATRIX, 1, 1, 0);
    expect(seatsOf(removed, 1)).toEqual([["manager"], [P.nbhat]]);
    expect(removed[1].steps[1]).toEqual({ seats: [person(P.nbhat)] });
    expect(addSeat(MATRIX, 0, 0, rm)[0].steps[0].seats).toHaveLength(2);
  });

  it("never mutates the draft it was given", () => {
    addStep(MATRIX, 0);
    removeStep(MATRIX, 1, 0);
    moveStep(MATRIX, 2, 0, "down");
    groupWithNext(MATRIX, 2, 1);
    ungroup(MATRIX, 1, 1);
    addSeat(MATRIX, 1, 1, person(P.pnair));
    removeSeat(MATRIX, 1, 1, 0);
    expect(MATRIX).toEqual(frozen);
  });
});
