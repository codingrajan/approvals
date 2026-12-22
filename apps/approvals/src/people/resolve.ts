// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Manager resolution (PRD F2, D-024/D-028) — pure, no I/O.
 *
 * A "Requester's manager" step is resolved at submit time from the one-level
 * manager map, producing a named person for the kernel's chain (kernel
 * semantics untouched: the kernel only ever sees a fully-named chain). This
 * module decides who; blocking a self-resolved route is S6's submit check,
 * and chain-level publish checks (fallback seated on a route, delegate
 * collisions) are S5's.
 */

export interface Person {
  id: string;
  manager_person_id: string | null;
}

export type Resolution =
  | {
      ok: true;
      personId: string;
      from: "requester_manager" | "manager_fallback";
      /** The resolved approver is the requester (D-028: blocked at submit, not here). */
      selfResolved: boolean;
    }
  | { ok: false; code: "unknown_requester" | "unknown_manager" | "no_fallback" };

export function resolveRequesterManager(
  people: readonly Person[],
  requesterId: string,
  fallbackPersonId: string | null,
): Resolution {
  const byId = new Map(people.map((p) => [p.id, p]));
  const requester = byId.get(requesterId);
  if (!requester) return { ok: false, code: "unknown_requester" };

  const managerId = requester.manager_person_id;
  if (managerId !== null) {
    if (!byId.has(managerId)) return { ok: false, code: "unknown_manager" };
    return {
      ok: true,
      personId: managerId,
      from: "requester_manager",
      selfResolved: managerId === requesterId,
    };
  }

  if (fallbackPersonId === null || !byId.has(fallbackPersonId)) {
    return { ok: false, code: "no_fallback" };
  }
  return {
    ok: true,
    personId: fallbackPersonId,
    from: "manager_fallback",
    selfResolved: fallbackPersonId === requesterId,
  };
}

export type MapFinding =
  | { code: "self_manager" | "no_manager" | "unknown_manager"; personId: string }
  | { code: "fallback_unset" | "fallback_unknown" };

/**
 * What the map alone shows at publish (the static half of D-028's split),
 * in a stable order: per-person findings by code then person id, then the
 * fallback finding. `no_manager` is information (that member routes to the
 * fallback), not an error; severity is the publish screen's call (S5).
 */
export function mapFindings(
  people: readonly Person[],
  fallbackPersonId: string | null,
): MapFinding[] {
  const ids = new Set(people.map((p) => p.id));
  const perPerson: { code: "self_manager" | "no_manager" | "unknown_manager"; personId: string }[] =
    [];
  for (const p of people) {
    if (p.manager_person_id === null) perPerson.push({ code: "no_manager", personId: p.id });
    else if (p.manager_person_id === p.id) perPerson.push({ code: "self_manager", personId: p.id });
    else if (!ids.has(p.manager_person_id))
      perPerson.push({ code: "unknown_manager", personId: p.id });
  }
  perPerson.sort((a, b) =>
    a.code === b.code ? a.personId.localeCompare(b.personId) : a.code.localeCompare(b.code),
  );

  const findings: MapFinding[] = perPerson;
  const someoneNeedsFallback = perPerson.some((f) => f.code === "no_manager");
  if (someoneNeedsFallback && fallbackPersonId === null) findings.push({ code: "fallback_unset" });
  if (fallbackPersonId !== null && !ids.has(fallbackPersonId))
    findings.push({ code: "fallback_unknown" });
  return findings;
}

export interface OooRegistration {
  person_id: string;
  delegate_person_id: string;
  from_date: string;
  to_date: string;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Who covers `personId` on `onDate` (a workspace-local calendar date,
 * YYYY-MM-DD; turning an instant into that date is the caller's, with the
 * workspace timezone). Dates are inclusive. The registry refuses overlaps
 * (set_ooo_delegate), so at most one registration matches.
 */
export function activeDelegate(
  registrations: readonly OooRegistration[],
  personId: string,
  onDate: string,
): string | null {
  if (!ISO_DATE.test(onDate)) throw new Error(`onDate must be YYYY-MM-DD, got "${onDate}"`);
  const hit = registrations.find(
    (r) => r.person_id === personId && r.from_date <= onDate && onDate <= r.to_date,
  );
  return hit ? hit.delegate_person_id : null;
}
