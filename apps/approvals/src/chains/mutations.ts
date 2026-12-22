// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Chain mutations (02 §5 A3b): row-level operations on a draft's bands —
 * never a canvas gesture. Each returns a new value and leaves its input
 * untouched; an out-of-range or edge move is a no-op. Emptied bands and
 * steps are kept (validation reports them); nothing is silently deleted.
 */
import type { Band, SeatDef, StepDef } from "./routes";

function withSteps(
  bands: readonly Band[],
  b: number,
  edit: (steps: StepDef[]) => StepDef[],
): Band[] {
  return bands.map((band, i) =>
    i === b ? { ...band, steps: edit(band.steps.map((s) => ({ seats: [...s.seats] }))) } : band,
  );
}

/** Adds an empty step at `at` (default: the end of the band). */
export function addStep(bands: readonly Band[], b: number, at?: number): Band[] {
  return withSteps(bands, b, (steps) => {
    steps.splice(at ?? steps.length, 0, { seats: [] });
    return steps;
  });
}

export function removeStep(bands: readonly Band[], b: number, step: number): Band[] {
  return withSteps(bands, b, (steps) => steps.filter((_, i) => i !== step));
}

export function moveStep(
  bands: readonly Band[],
  b: number,
  step: number,
  dir: "up" | "down",
): Band[] {
  return withSteps(bands, b, (steps) => {
    const to = dir === "up" ? step - 1 : step + 1;
    if (step < 0 || step >= steps.length || to < 0 || to >= steps.length) return steps;
    [steps[step], steps[to]] = [steps[to], steps[step]];
    return steps;
  });
}

/** Joins `step` and the step after it into one all-must-approve step. */
export function groupWithNext(bands: readonly Band[], b: number, step: number): Band[] {
  return withSteps(bands, b, (steps) => {
    if (step < 0 || step + 1 >= steps.length) return steps;
    steps.splice(step, 2, { seats: [...steps[step].seats, ...steps[step + 1].seats] });
    return steps;
  });
}

/** Splits a parallel step into sequential steps, in listed order. */
export function ungroup(bands: readonly Band[], b: number, step: number): Band[] {
  return withSteps(bands, b, (steps) => {
    if (step < 0 || step >= steps.length) return steps;
    steps.splice(step, 1, ...steps[step].seats.map((seat) => ({ seats: [seat] })));
    return steps;
  });
}

export function addSeat(bands: readonly Band[], b: number, step: number, seat: SeatDef): Band[] {
  return withSteps(bands, b, (steps) => {
    if (steps[step]) steps[step].seats.push(seat);
    return steps;
  });
}

/** Removes a seat; a group left with one seat is simply a step. */
export function removeSeat(bands: readonly Band[], b: number, step: number, seat: number): Band[] {
  return withSteps(bands, b, (steps) => {
    if (steps[step]) steps[step].seats = steps[step].seats.filter((_, i) => i !== seat);
    return steps;
  });
}
