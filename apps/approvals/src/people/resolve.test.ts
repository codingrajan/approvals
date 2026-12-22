// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Person, activeDelegate, mapFindings, resolveRequesterManager } from "./resolve";

const dir = path.resolve(__dirname, "../../../../fixtures/approvals");
const people = JSON.parse(readFileSync(path.join(dir, "people.json"), "utf8")) as Person[];
const [workspace] = JSON.parse(readFileSync(path.join(dir, "workspaces.json"), "utf8")) as {
  settings: { manager_fallback_person_id: string };
}[];
const FALLBACK = workspace.settings.manager_fallback_person_id;

const id = (name: string) =>
  (people as (Person & { display_name: string })[]).find((p) => p.display_name === name)!.id;

describe("resolveRequesterManager (PRD F2, D-028) — fixture manager map", () => {
  it("routes a requester to their manager", () => {
    expect(resolveRequesterManager(people, id("Priya Nair"), FALLBACK)).toEqual({
      ok: true,
      personId: id("Rohan Sharma"),
      from: "requester_manager",
      selfResolved: false,
    });
  });

  it("routes two requesters with different managers from the same rule (F2 acceptance)", () => {
    const rohan = resolveRequesterManager(people, id("Rohan Sharma"), FALLBACK);
    const arjun = resolveRequesterManager(people, id("Arjun Mehta"), FALLBACK);
    expect(rohan.ok && rohan.personId).toBe(id("Anita Verma"));
    expect(arjun.ok && arjun.personId).toBe(id("Rohan Sharma"));
  });

  it("sends a member with no manager to the named fallback", () => {
    expect(resolveRequesterManager(people, id("Dev Kapoor"), FALLBACK)).toEqual({
      ok: true,
      personId: FALLBACK,
      from: "manager_fallback",
      selfResolved: false,
    });
  });

  it("resolves a self edge to the requester and says so (S6 blocks it at submit)", () => {
    expect(resolveRequesterManager(people, id("Anita Verma"), FALLBACK)).toEqual({
      ok: true,
      personId: id("Anita Verma"),
      from: "requester_manager",
      selfResolved: true,
    });
  });

  it("marks the fallback resolving to themselves as self-resolved", () => {
    const map: Person[] = [{ id: "f", manager_person_id: null }];
    expect(resolveRequesterManager(map, "f", "f")).toEqual({
      ok: true,
      personId: "f",
      from: "manager_fallback",
      selfResolved: true,
    });
  });

  it("refuses rather than guesses", () => {
    expect(resolveRequesterManager(people, "nobody", FALLBACK)).toEqual({
      ok: false,
      code: "unknown_requester",
    });
    expect(resolveRequesterManager(people, id("Dev Kapoor"), null)).toEqual({
      ok: false,
      code: "no_fallback",
    });
    expect(resolveRequesterManager(people, id("Dev Kapoor"), "ghost")).toEqual({
      ok: false,
      code: "no_fallback",
    });
    const dangling: Person[] = [{ id: "r", manager_person_id: "gone" }];
    expect(resolveRequesterManager(dangling, "r", FALLBACK)).toEqual({
      ok: false,
      code: "unknown_manager",
    });
  });
});

describe("mapFindings — what the map alone shows at publish (D-028 static half)", () => {
  it("flags the fixture's self edge and lists the member who will go to the fallback", () => {
    expect(mapFindings(people, FALLBACK)).toEqual([
      { code: "no_manager", personId: id("Dev Kapoor") },
      { code: "self_manager", personId: id("Anita Verma") },
    ]);
  });

  it("flags a missing or unknown fallback only when someone needs it", () => {
    const map: Person[] = [
      { id: "a", manager_person_id: "b" },
      { id: "b", manager_person_id: null },
    ];
    expect(mapFindings(map, null)).toContainEqual({ code: "fallback_unset" });
    expect(mapFindings(map, "ghost")).toContainEqual({ code: "fallback_unknown" });
    const noneNeed: Person[] = [
      { id: "a", manager_person_id: "b" },
      { id: "b", manager_person_id: "a" },
    ];
    expect(mapFindings(noneNeed, null)).toEqual([]);
  });

  it("flags a manager id that names nobody", () => {
    expect(mapFindings([{ id: "a", manager_person_id: "gone" }], "a")).toEqual([
      { code: "unknown_manager", personId: "a" },
    ]);
  });
});

describe("activeDelegate — who covers a person on a date (dates inclusive)", () => {
  const regs = [
    { person_id: "p", delegate_person_id: "d1", from_date: "2026-10-01", to_date: "2026-10-05" },
    { person_id: "p", delegate_person_id: "d2", from_date: "2026-10-06", to_date: "2026-10-07" },
    { person_id: "q", delegate_person_id: "d3", from_date: "2026-10-01", to_date: "2026-10-31" },
  ];

  it("answers inside, on both boundaries, and across adjacent registrations", () => {
    expect(activeDelegate(regs, "p", "2026-10-01")).toBe("d1");
    expect(activeDelegate(regs, "p", "2026-10-05")).toBe("d1");
    expect(activeDelegate(regs, "p", "2026-10-06")).toBe("d2");
  });

  it("answers null outside every window and for anyone else", () => {
    expect(activeDelegate(regs, "p", "2026-09-30")).toBeNull();
    expect(activeDelegate(regs, "p", "2026-10-08")).toBeNull();
    expect(activeDelegate(regs, "r", "2026-10-02")).toBeNull();
  });

  it("refuses a date that is not YYYY-MM-DD rather than comparing strings wrongly", () => {
    expect(() => activeDelegate(regs, "p", "2026-10-1")).toThrow(/YYYY-MM-DD/);
  });
});
