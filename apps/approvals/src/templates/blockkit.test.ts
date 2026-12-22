// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type TemplateVersion, modalFor } from "./blockkit";

// 02 §4 M1: "Template fields in order; amount field with currency prefix;
// validation inline (Slack-native)". The modal is built from the published
// definition only — nothing here is a second copy of the form.
type Block = {
  type: string;
  block_id: string;
  optional?: boolean;
  label: { type: string; text: string };
  hint?: { type: string; text: string };
  element: Record<string, unknown> & { type: string; action_id: string };
};

const tv = (fields: unknown[], over: Partial<TemplateVersion> = {}): TemplateVersion => ({
  templateId: "7f3c2a10-0000-4000-8000-000000000201",
  version: 3,
  name: "Spend request",
  fields: fields as TemplateVersion["fields"],
  ...over,
});
const field = (over: Record<string, unknown>) => ({
  key: "k",
  label: "L",
  required: true,
  ...over,
});
const blocks = (t: TemplateVersion, base = "INR") => modalFor(t, base).blocks as Block[];

describe("modalFor — Block Kit request modal (M1)", () => {
  it("is a modal that carries which template version it came from", () => {
    const view = modalFor(tv([field({ type: "date" })]), "INR");
    expect(view.type).toBe("modal");
    expect(view.callback_id).toBe("approvals.request");
    expect(JSON.parse(view.private_metadata)).toEqual({
      template_id: "7f3c2a10-0000-4000-8000-000000000201",
      version: 3,
    });
    expect(view.submit).toEqual({ type: "plain_text", text: "Submit" });
    expect(view.close).toEqual({ type: "plain_text", text: "Cancel" });
  });

  it("keeps the title within Slack's 24 characters", () => {
    const view = modalFor(
      tv([field({ type: "date" })], { name: "Quarterly marketing spend" }),
      "INR",
    );
    expect(view.title.text.length).toBeLessThanOrEqual(24);
    expect(view.title.text.endsWith("…")).toBe(true);
    expect(modalFor(tv([field({ type: "date" })]), "INR").title.text).toBe("Spend request");
  });

  it("renders fields in definition order, one input block each, keyed by field key", () => {
    const b = blocks(
      tv([
        field({ key: "vendor", type: "short_text" }),
        field({ key: "why", type: "long_text" }),
        field({ key: "centre", type: "select", options: ["Design", "Ops"] }),
        field({ key: "by", type: "date" }),
        field({ key: "quote", type: "link" }),
      ]),
    );
    expect(b.map((x) => [x.type, x.block_id, x.element.type])).toEqual([
      ["input", "f:vendor", "plain_text_input"],
      ["input", "f:why", "plain_text_input"],
      ["input", "f:centre", "static_select"],
      ["input", "f:by", "datepicker"],
      ["input", "f:quote", "url_text_input"],
    ]);
    expect(b.every((x) => x.element.action_id === "value")).toBe(true);
    expect(b[0].element.multiline).toBe(false);
    expect(b[1].element.multiline).toBe(true);
    expect(b[2].element.options).toEqual([
      { text: { type: "plain_text", text: "Design" }, value: "Design" },
      { text: { type: "plain_text", text: "Ops" }, value: "Ops" },
    ]);
  });

  it("maps required to Slack's optional flag, and help to the hint", () => {
    const b = blocks(
      tv([
        field({ key: "a", type: "short_text", required: true, help: "As on the invoice." }),
        field({ key: "b", type: "short_text", required: false }),
      ]),
    );
    expect(b[0].optional).toBe(false);
    expect(b[0].hint).toEqual({ type: "plain_text", text: "As on the invoice." });
    expect(b[1].optional).toBe(true);
    expect(b[1].hint).toBeUndefined();
  });

  it("passes a text field's max_length through", () => {
    const b = blocks(tv([field({ type: "long_text", max_length: 500 })]));
    expect(b[0].element.max_length).toBe(500);
  });

  it("renders a base-only amount as a decimal number with the currency in its label", () => {
    const b = blocks(tv([field({ key: "amount", type: "amount", label: "Amount" })]));
    expect(b).toHaveLength(1);
    expect(b[0].label.text).toBe("Amount (INR)");
    expect(b[0].element).toMatchObject({
      type: "number_input",
      is_decimal_allowed: true,
      min_value: "0.01",
    });
  });

  it("adds a currency picker (base preselected) only when the field allows several", () => {
    const b = blocks(
      tv([field({ key: "amount", type: "amount", label: "Amount", currencies: ["INR", "USD"] })]),
    );
    expect(b.map((x) => x.block_id)).toEqual(["f:amount", "f:amount:currency"]);
    expect(b[0].label.text).toBe("Amount");
    expect(b[1].optional).toBe(false);
    expect(b[1].element.type).toBe("static_select");
    expect(b[1].element.initial_option).toEqual({
      text: { type: "plain_text", text: "INR" },
      value: "INR",
    });
  });

  it("adds a recurring checkbox, always optional, only when the field allows it", () => {
    const b = blocks(
      tv([
        field({
          key: "amount",
          type: "amount",
          label: "Amount",
          recurring_allowed: true,
          threshold_basis: "annualised",
        }),
      ]),
    );
    expect(b.map((x) => x.block_id)).toEqual(["f:amount", "f:amount:recurring"]);
    expect(b[1].optional).toBe(true);
    expect(b[1].element.type).toBe("checkboxes");
    expect(b[1].element.options).toEqual([
      { text: { type: "plain_text", text: "Recurring — monthly" }, value: "monthly" },
    ]);
    expect(b[1].hint?.text).toMatch(/annualised/);
  });

  it("stays inside Slack's 100-block limit at the 30-field cap", () => {
    const fields = [
      field({
        key: "amount",
        type: "amount",
        currencies: ["INR", "USD"],
        recurring_allowed: true,
        threshold_basis: "monthly",
      }),
      ...Array.from({ length: 29 }, (_, i) => field({ key: `k${i}`, type: "date" })),
    ];
    expect(blocks(tv(fields)).length).toBeLessThanOrEqual(100);
  });

  it("refuses to render a definition that does not validate", () => {
    expect(() => modalFor(tv([field({ type: "file" })]), "INR")).toThrow(/unknown_type/);
  });
});
