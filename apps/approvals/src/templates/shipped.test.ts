// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { validateRoutes } from "../chains/routes";
import { validateFields } from "./fields";
import { SHIPPED_TEMPLATES } from "./shipped";

describe("the three shipped templates (PRD F1)", () => {
  it("are spend request, PTO request and content sign-off", () => {
    expect(SHIPPED_TEMPLATES.map((t) => t.name)).toEqual([
      "Spend request",
      "PTO request",
      "Content sign-off",
    ]);
  });

  it("each validates against an INR workspace", () => {
    for (const t of SHIPPED_TEMPLATES) {
      const r = validateFields(t.fields, { baseCurrency: "INR" });
      expect(r.ok, `${t.name}: ${JSON.stringify(!r.ok && r.errors)}`).toBe(true);
    }
  });

  it("use all six field types between them, and nothing else", () => {
    const used = new Set(SHIPPED_TEMPLATES.flatMap((t) => t.fields.map((x) => x.type)));
    expect([...used].sort()).toEqual([
      "amount",
      "date",
      "link",
      "long_text",
      "select",
      "short_text",
    ]);
  });

  it("spend request carries cost centre, GL line and a recurring-capable amount (F2, F5)", () => {
    const spend = SHIPPED_TEMPLATES.find((t) => t.name === "Spend request")!;
    const keys = spend.fields.map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(["amount", "cost_centre", "gl_line"]));
    const amount = spend.fields.find((x) => x.type === "amount");
    expect(amount).toMatchObject({ required: true, recurring_allowed: true });
  });

  it("each ships a default chain naming no person: one band, the requester's manager (S5)", () => {
    for (const t of SHIPPED_TEMPLATES) {
      expect(t.routes).toEqual([
        { steps: [{ seats: [{ target: { kind: "requester_manager" } }] }] },
      ]);
      const r = validateRoutes(t.routes, {
        hasAmountField: t.fields.some((x) => x.type === "amount"),
        people: [
          { id: "p-a", manager_person_id: "p-b" },
          { id: "p-b", manager_person_id: "p-a" },
        ],
        fallbackPersonId: "p-a",
      });
      expect(r.ok, `${t.name}: ${JSON.stringify(r.findings)}`).toBe(true);
    }
  });
});
