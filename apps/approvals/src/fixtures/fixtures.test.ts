// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateRoutes } from "../chains/routes";
import { type Field, amountCurrencies, validateFields } from "../templates/fields";

// fixtures/approvals (packet S0 step 7; EXECUTION §3 item 3): one workspace, a
// manager map with a self-resolving edge and a missing manager (→ the named
// fallback), three templates, one USD request (S19's fixture, D-028).
const dir = path.resolve(__dirname, "../../../../fixtures/approvals");
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(dir, name), "utf8")) as T;

type Workspace = {
  id: string;
  base_currency: string;
  settings: { timezone: string; manager_fallback_person_id: string };
};
type Person = { id: string; display_name: string; manager_person_id: string | null };
type Seat = {
  target: { kind: "person"; person_id: string } | { kind: "requester_manager" };
  delegate_person_id?: string;
};
type Step = { seats: Seat[] };
type Route = { at_least?: number; below?: number; steps: Step[] };
type Template = {
  id: string;
  name: string;
  fields: { key: string; type: string }[];
  routes: Route[];
};
type Request = {
  ref: string;
  template_id: string;
  requester_person_id: string;
  currency: string;
  amount: number;
  fx_rate: number | null;
  fx_date: string | null;
  recurring: boolean;
  annualised: number | null;
  chain_snapshot: {
    manager_map_as_at: string;
    steps: { step: number; person_id: string; resolved_from: string }[];
  };
};

const workspaces = load<Workspace[]>("workspaces.json");
const people = load<Person[]>("people.json");
const templates = load<Template[]>("templates.json");
const requests = load<Request[]>("requests.json");
const ws = workspaces[0];
const byId = new Map(people.map((p) => [p.id, p]));

const FIELD_TYPES = ["short_text", "long_text", "amount", "select", "date", "link"];

describe("fixtures/approvals", () => {
  it("has exactly one workspace, INR base, with a named fallback person", () => {
    expect(workspaces).toHaveLength(1);
    expect(ws.base_currency).toBe("INR");
    expect(byId.has(ws.settings.manager_fallback_person_id)).toBe(true);
  });

  it("every manager reference resolves inside the fixture", () => {
    for (const p of people) {
      if (p.manager_person_id !== null) expect(byId.has(p.manager_person_id)).toBe(true);
    }
  });

  it("carries exactly one self-resolving manager edge (flagged at publish, D-028)", () => {
    expect(people.filter((p) => p.manager_person_id === p.id)).toHaveLength(1);
  });

  it("carries exactly one member with no manager (resolves to the fallback)", () => {
    const orphans = people.filter((p) => p.manager_person_id === null);
    expect(orphans).toHaveLength(1);
    expect(orphans[0].id).not.toBe(ws.settings.manager_fallback_person_id);
  });

  it("never seats the fallback person on a route (D-028)", () => {
    const fallback = ws.settings.manager_fallback_person_id;
    for (const t of templates)
      for (const r of t.routes)
        for (const s of r.steps)
          for (const seat of s.seats)
            expect(seat.target.kind === "person" && seat.target.person_id === fallback).toBe(false);
  });

  it("ships the three templates, using only — and all of — the six field types (D-015)", () => {
    expect(templates.map((t) => t.name).sort()).toEqual([
      "Content sign-off",
      "PTO request",
      "Spend request",
    ]);
    const used = new Set(templates.flatMap((t) => t.fields.map((f) => f.type)));
    expect([...used].sort()).toEqual([...FIELD_TYPES].sort());
  });

  it("spend request carries cost centre and GL line (F5) and a requester's-manager step", () => {
    const spend = templates.find((t) => t.name === "Spend request")!;
    const keys = spend.fields.map((f) => f.key);
    expect(keys).toContain("cost_centre");
    expect(keys).toContain("gl_line");
    const seats = spend.routes.flatMap((r) => r.steps.flatMap((s) => s.seats));
    expect(seats).toContainEqual({ target: { kind: "requester_manager" } });
  });

  it("has one non-base request with a frozen FX rate and date (D-028)", () => {
    const foreign = requests.filter((r) => r.currency !== ws.base_currency);
    expect(foreign).toHaveLength(1);
    const usd = foreign[0];
    expect(usd.currency).toBe("USD");
    expect(usd.fx_rate).toBeGreaterThan(0);
    expect(usd.fx_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const r of requests.filter((x) => x.currency === ws.base_currency)) {
      expect(r.fx_rate).toBeNull();
      expect(r.fx_date).toBeNull();
    }
  });

  it("states annualised figures only for recurring amounts, as amount × 12", () => {
    for (const r of requests) {
      if (r.recurring) expect(r.annualised).toBe(r.amount * 12);
      else expect(r.annualised).toBeNull();
    }
  });

  it("every template validates as a field definition (S4)", () => {
    for (const t of templates) {
      const r = validateFields(t.fields, { baseCurrency: ws.base_currency });
      expect(r.ok, `${t.name}: ${JSON.stringify(!r.ok && r.errors)}`).toBe(true);
    }
  });

  it("every template's routes validate with no errors against the fixture map (S5)", () => {
    for (const t of templates) {
      const r = validateRoutes(t.routes, {
        hasAmountField: t.fields.some((x) => x.type === "amount"),
        people,
        fallbackPersonId: ws.settings.manager_fallback_person_id,
      });
      expect(r.ok, `${t.name}: ${JSON.stringify(r.findings)}`).toBe(true);
    }
  });

  it("every request is in a currency its template's amount field allows", () => {
    for (const r of requests) {
      const t = templates.find((x) => x.id === r.template_id)!;
      const amount = t.fields.find((x) => x.type === "amount") as Field & { type: "amount" };
      expect(amountCurrencies(amount, ws.base_currency)).toContain(r.currency);
    }
  });

  it("stamps each chain with the manager map it resolved against, step 1 = the requester's manager", () => {
    for (const r of requests) {
      expect(r.chain_snapshot.manager_map_as_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const first = r.chain_snapshot.steps.find((s) => s.step === 1)!;
      expect(first.resolved_from).toBe("requester_manager");
      expect(first.person_id).toBe(byId.get(r.requester_person_id)!.manager_person_id);
      expect(templates.some((t) => t.id === r.template_id)).toBe(true);
    }
  });
});
