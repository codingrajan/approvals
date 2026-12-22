// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WebForm } from "./WebForm";
import { modalFor } from "./blockkit";
import { SHIPPED_TEMPLATES } from "./shipped";

// 02 §2 web form + 03 §5 WebFormPage: one column, labels above, works without
// JavaScript (a plain POST). Built from the same definition as the modal.
const field = (over: Record<string, unknown>) => ({
  key: "k",
  label: "L",
  required: true,
  ...over,
});
const html = (fields: unknown[], base = "INR") =>
  renderToStaticMarkup(
    <WebForm
      template={{ templateId: "t1", version: 2, name: "Spend request", fields: fields as never }}
      baseCurrency={base}
      action="/f/tok123"
    />,
  );

// The element whose opening tag matches `tag` and carries `attr="value"`,
// as {tag, attrs}; attribute order is React's business, not the test's.
function el(h: string, tag: string, attr: string, value: string) {
  for (const m of h.matchAll(new RegExp(`<(${tag})\\b([^>]*)>`, "g"))) {
    const attrs = Object.fromEntries(
      [...m[2].matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? ""]),
    );
    if (attrs[attr] === value) return { tag: m[1], attrs };
  }
  return undefined;
}

describe("<WebForm> — the web form from the published definition", () => {
  it("is a plain POST form with no script, carrying the template version", () => {
    const h = html([field({ type: "date" })]);
    expect(el(h, "form", "action", "/f/tok123")?.attrs.method).toBe("post");
    expect(h).not.toMatch(/<script/i);
    expect(el(h, "input", "name", "template_version")?.attrs).toMatchObject({
      type: "hidden",
      value: "2",
    });
    expect(h).toMatch(/<button type="submit"[^>]*>Submit request<\/button>/);
  });

  it("renders each type as the matching native control", () => {
    const h = html([
      field({ key: "vendor", type: "short_text", max_length: 120 }),
      field({ key: "why", type: "long_text" }),
      field({ key: "centre", type: "select", options: ["Design", "Ops"] }),
      field({ key: "by", type: "date" }),
      field({ key: "quote", type: "link" }),
    ]);
    expect(el(h, "input", "name", "vendor")?.attrs).toMatchObject({
      type: "text",
      maxLength: "120",
    });
    expect(el(h, "textarea", "name", "why")).toBeDefined();
    expect(el(h, "select", "name", "centre")).toBeDefined();
    expect(h).toContain('<option value="Design">Design</option>');
    expect(el(h, "input", "name", "by")?.attrs.type).toBe("date");
    expect(el(h, "input", "name", "quote")?.attrs.type).toBe("url");
  });

  it("labels every control above it, marks optional fields in words, and links hints", () => {
    const h = html([
      field({ key: "vendor", type: "short_text", label: "Vendor", help: "As on the invoice." }),
      field({ key: "by", type: "date", label: "Needed by", required: false }),
    ]);
    expect(h).toMatch(/<label for="f-vendor"[^>]*>Vendor<\/label>/);
    expect(h).toMatch(/<label for="f-by"[^>]*>Needed by \(optional\)<\/label>/);
    expect(el(h, "input", "id", "f-vendor")?.attrs).toHaveProperty("required");
    expect(el(h, "input", "id", "f-by")?.attrs).not.toHaveProperty("required");
    expect(h).toMatch(/<p id="f-vendor-hint"[^>]*>As on the invoice\.<\/p>/);
    expect(el(h, "input", "id", "f-vendor")?.attrs["aria-describedby"]).toBe("f-vendor-hint");
    expect(h.indexOf('<label for="f-vendor"')).toBeLessThan(h.indexOf('id="f-vendor"'));
  });

  it("renders the amount as a decimal number, with currency and recurring controls only when allowed", () => {
    const single = html([field({ key: "amount", type: "amount", label: "Amount" })]);
    expect(el(single, "input", "name", "amount")?.attrs).toMatchObject({
      type: "number",
      min: "0.01",
      step: "0.01",
      inputMode: "decimal",
    });
    // one allowed currency is implied by the label on both surfaces (no control)
    expect(single).toMatch(/Amount \(INR\)/);
    expect(single).not.toContain('name="amount.currency"');
    expect(single).not.toContain('name="amount.recurring"');

    const multi = html([
      field({
        key: "amount",
        type: "amount",
        label: "Amount",
        currencies: ["INR", "USD"],
        recurring_allowed: true,
        threshold_basis: "annualised",
      }),
    ]);
    expect(el(multi, "select", "name", "amount.currency")).toBeDefined();
    expect(multi).toMatch(/<option value="INR" selected="">INR<\/option>/);
    expect(el(multi, "input", "name", "amount.recurring")?.attrs).toMatchObject({
      type: "checkbox",
      value: "monthly",
    });
  });

  it("refuses to render a definition that does not validate", () => {
    expect(() => html([field({ type: "file" })])).toThrow(/unknown_type/);
  });
});

describe("one definition, two surfaces (S4 output)", () => {
  // Slack block ids are `f:<key>[:currency|:recurring]`; web names are
  // `<key>[.currency|.recurring]`. Normalised, the two sets must be equal for
  // every shipped template, so neither surface can grow or lose a field alone.
  const fromModal = (t: (typeof SHIPPED_TEMPLATES)[number]) =>
    (modalFor({ templateId: "t", version: 1, ...t }, "INR").blocks as { block_id: string }[])
      .map((b) => b.block_id.replace(/^f:/, "").replace(":", "."))
      .sort();
  const fromForm = (t: (typeof SHIPPED_TEMPLATES)[number]) =>
    [
      ...renderToStaticMarkup(
        <WebForm
          template={{ templateId: "t", version: 1, ...t }}
          baseCurrency="INR"
          action="/f/x"
        />,
      ).matchAll(/name="([^"]+)"/g),
    ]
      .map((m) => m[1])
      .filter((n) => n !== "template_version")
      .sort();

  for (const t of SHIPPED_TEMPLATES) {
    it(`${t.name}: modal block ids = web form field names`, () => {
      expect(fromModal(t)).toEqual(fromForm(t));
      expect(fromModal(t).length).toBeGreaterThanOrEqual(t.fields.length);
    });
  }
});
