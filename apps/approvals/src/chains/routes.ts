// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * A template's chain (`templates.routes`, PRD F2, 02 §5 A3): amount bands in
 * the workspace base currency, each an ordered list of steps; a step is one
 * seat or a parallel group (every seat approves); a seat is a named person or
 * "Requester's manager", with an optional named delegate. `validateRoutes`
 * is the publish-time check (packets/S5.md ruling 3, AP-D-012): structure,
 * people, and the static half of D-028. Evaluation is the kernel's
 * (`policy.ts` compiles; `@newideas/kernel-approvals/chain` evaluates).
 */
import { type Person, mapFindings } from "../people/resolve";

export type SeatTarget = { kind: "person"; person_id: string } | { kind: "requester_manager" };

export interface SeatDef {
  target: SeatTarget;
  /** The seat's named delegate: where a target-less Delegate act routes (kernel Seat.delegate). */
  delegate_person_id?: string;
}

export interface StepDef {
  seats: SeatDef[];
}

/** Applies when at_least ≤ amount < below (either bound optional), in base currency. */
export interface Band {
  at_least?: number;
  below?: number;
  steps: StepDef[];
}

export interface Finding {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  band?: number;
  step?: number;
  seat?: number;
  personId?: string;
}

export interface RoutesContext {
  /** Bands need an amount to compare; a template without one has a single unbounded band. */
  hasAmountField: boolean;
  people: readonly Person[];
  fallbackPersonId: string | null;
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isThreshold = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0;

export function validateRoutes(
  input: unknown,
  ctx: RoutesContext,
): { ok: boolean; routes?: Band[]; findings: Finding[] } {
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const error = (code: string, message: string, at: Partial<Finding> = {}) =>
    add({ severity: "error", code, message, ...at });

  if (!Array.isArray(input)) {
    error("not_an_array", "routes must be a list of amount bands");
    return { ok: false, findings };
  }
  if (input.length === 0) {
    error("no_bands", "a chain needs at least one band");
    return { ok: false, findings };
  }

  const known = new Set(ctx.people.map((p) => p.id));
  let usesManager = false;
  let shapeOk = true;

  // --- bands: shape, thresholds, partition of [0, ∞) in listed order ---
  input.forEach((raw, b) => {
    if (!isObject(raw) || !Array.isArray(raw.steps)) {
      error("bad_band", "a band is {at_least?, below?, steps}", { band: b });
      shapeOk = false;
      return;
    }
    for (const k of ["at_least", "below"] as const) {
      if (raw[k] !== undefined && !isThreshold(raw[k])) {
        error("bad_threshold", `${k} is a positive amount`, { band: b });
      }
    }
    if (
      isThreshold(raw.at_least) &&
      isThreshold(raw.below) &&
      (raw.below as number) <= (raw.at_least as number)
    ) {
      error("bad_threshold", "a band must end above where it starts", { band: b });
    }
  });
  if (!shapeOk) return { ok: false, findings };
  const bands = input as Band[];

  if (
    !ctx.hasAmountField &&
    (bands.length > 1 || bands[0].at_least !== undefined || bands[0].below !== undefined)
  ) {
    error(
      "bands_need_amount",
      "a template without an amount field has one band with no thresholds",
    );
  } else {
    if (bands[0].at_least !== undefined) {
      error("bands_start", "the first band must start at zero (leave at_least empty)", { band: 0 });
    }
    if (bands[bands.length - 1].below !== undefined) {
      error("bands_end", "the last band must be open-ended (leave below empty)", {
        band: bands.length - 1,
      });
    }
    for (let b = 1; b < bands.length; b++) {
      const prevEnd = bands[b - 1].below;
      const start = bands[b].at_least;
      if (prevEnd === undefined || (start !== undefined && start < prevEnd)) {
        error("bands_overlap", `band ${b + 1} overlaps band ${b}`, { band: b });
      } else if (start === undefined || start > prevEnd) {
        error("bands_gap", `amounts between band ${b} and band ${b + 1} route nowhere`, {
          band: b,
        });
      }
    }
  }

  // --- steps and seats ---
  bands.forEach((band, b) => {
    if (band.steps.length === 0) {
      error("band_no_steps", `band ${b + 1} needs at least one step`, { band: b });
    }
    const seatedOnBand = new Set<string>();
    for (const step of band.steps) {
      for (const seat of step.seats ?? []) {
        if (seat?.target?.kind === "person") seatedOnBand.add(seat.target.person_id);
      }
    }
    band.steps.forEach((step, s) => {
      if (!isObject(step) || !Array.isArray(step.seats) || step.seats.length === 0) {
        error("step_no_seats", `band ${b + 1} step ${s + 1} needs an approver`, {
          band: b,
          step: s,
        });
        return;
      }
      const inStep = new Set<string>();
      step.seats.forEach((seat, k) => {
        const at = { band: b, step: s, seat: k };
        const target = seat?.target;
        let who: string;
        if (target?.kind === "requester_manager") {
          usesManager = true;
          who = "requester_manager";
        } else if (target?.kind === "person" && typeof target.person_id === "string") {
          who = target.person_id;
          if (!known.has(who))
            error("unknown_person", "this seat names nobody in the workspace", {
              ...at,
              personId: who,
            });
          if (who === ctx.fallbackPersonId) {
            error("fallback_seated", "the manager-map fallback must not be a chain seat", {
              ...at,
              personId: who,
            });
          }
        } else {
          error("bad_seat", "a seat is a person or the requester's manager", at);
          return;
        }
        if (inStep.has(who)) error("duplicate_seat", "the same approver twice in one step", at);
        inStep.add(who);

        const d = seat.delegate_person_id;
        if (d === undefined) return;
        if (!known.has(d)) {
          error("unknown_person", "this delegate names nobody in the workspace", {
            ...at,
            personId: d,
          });
          return;
        }
        if (d === ctx.fallbackPersonId) {
          error("fallback_seated", "the manager-map fallback must not be a delegate", {
            ...at,
            personId: d,
          });
        } else if (d === who) {
          error("delegate_is_approver", "a seat cannot delegate to its own approver", {
            ...at,
            personId: d,
          });
        } else if (
          step.seats.some(
            (o, j) => j !== k && o.target?.kind === "person" && o.target.person_id === d,
          )
        ) {
          error("delegate_collision", "the delegate already holds a seat in this step", {
            ...at,
            personId: d,
          });
        } else if (seatedOnBand.has(d)) {
          add({
            severity: "warning",
            code: "delegate_decides_twice",
            message: "this delegate also holds a seat on the band and could decide twice",
            ...at,
            personId: d,
          });
        }
      });
    });
  });

  // --- the manager map, only when a manager step is seated ---
  if (usesManager) {
    for (const f of mapFindings(ctx.people, ctx.fallbackPersonId)) {
      switch (f.code) {
        case "self_manager":
          add({
            severity: "warning",
            code: f.code,
            personId: f.personId,
            message: "this member's manager is themselves: their requests are blocked at submit",
          });
          break;
        case "no_manager":
          add({
            severity: "info",
            code: f.code,
            personId: f.personId,
            message: "this member has no manager: their manager steps go to the fallback",
          });
          break;
        case "unknown_manager":
          add({
            severity: "error",
            code: f.code,
            personId: f.personId,
            message: "this member's manager is not in the workspace",
          });
          break;
        default:
          add({
            severity: "error",
            code: f.code,
            message: "a manager step needs a fallback for members with no manager",
          });
      }
    }
  }

  const ok = !findings.some((f) => f.severity === "error");
  return ok ? { ok, routes: bands, findings } : { ok, findings };
}
