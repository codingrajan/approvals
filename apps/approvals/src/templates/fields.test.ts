// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type Field, amountCurrencies, validateFields } from "./fields";

const BASE = { baseCurrency: "INR" };
const f = (over: Record<string, unknown>) => ({ key: "k", label: "L", required: true, ...over });
const codes = (input: unknown, opts = BASE) => {
  const r = validateFields(input, opts);
  return r.ok ? [] : r.errors.map((e) => e.code);
};

describe("validateFields — the one definition both surfaces render (D-015)", () => {
  it("accepts every one of the six types", () => {
    const fields = [
      f({ key: "vendor", type: "short_text" }),
      f({ key: "why", type: "long_text", max_length: 2000 }),
      f({ key: "amount", type: "amount" }),
      f({ key: "cost_centre", type: "select", options: ["Design", "Ops"] }),
      f({ key: "needed_by", type: "date", required: false }),
      f({ key: "quote", type: "link", help: "A link, not an upload." }),
    ];
    const r = validateFields(fields, BASE);
    expect(r.ok).toBe(true);
    expect(r.ok && r.fields.map((x) => x.type)).toEqual([
      "short_text",
      "long_text",
      "amount",
      "select",
      "date",
      "link",
    ]);
  });

  it("refuses anything that is not a non-empty array of objects", () => {
    expect(codes(null)).toEqual(["not_an_array"]);
    expect(codes({})).toEqual(["not_an_array"]);
    expect(codes([])).toEqual(["empty"]);
    expect(codes(["x"])).toEqual(["not_an_object"]);
  });

  it("refuses a seventh type — file uploads above all (D-015)", () => {
    expect(codes([f({ type: "file" })])).toEqual(["unknown_type"]);
    expect(codes([f({ type: "number" })])).toEqual(["unknown_type"]);
  });

  it("requires well-formed, unique keys", () => {
    expect(codes([f({ key: "Vendor", type: "short_text" })])).toEqual(["bad_key"]);
    expect(codes([f({ key: "a.b", type: "short_text" })])).toEqual(["bad_key"]);
    expect(codes([f({ key: "x".repeat(41), type: "short_text" })])).toEqual(["bad_key"]);
    expect(
      codes([f({ key: "vendor", type: "short_text" }), f({ key: "vendor", type: "long_text" })]),
    ).toEqual(["duplicate_key"]);
  });

  it("requires a label, a boolean required flag, and bounded label/help text", () => {
    expect(codes([f({ type: "date", label: "  " })])).toEqual(["bad_label"]);
    expect(codes([f({ type: "date", label: "x".repeat(2001) })])).toEqual(["bad_label"]);
    expect(codes([f({ type: "date", required: "yes" })])).toEqual(["bad_required"]);
    expect(codes([f({ type: "date", help: "x".repeat(2001) })])).toEqual(["bad_help"]);
  });

  it("bounds text lengths to Slack's plain_text_input limit", () => {
    expect(codes([f({ type: "short_text", max_length: 0 })])).toEqual(["bad_max_length"]);
    expect(codes([f({ type: "long_text", max_length: 3001 })])).toEqual(["bad_max_length"]);
  });

  it("allows at most one amount field — the one thresholds route on", () => {
    expect(codes([f({ key: "a", type: "amount" }), f({ key: "b", type: "amount" })])).toEqual([
      "too_many_amount_fields",
    ]);
  });

  it("requires ISO currencies that include the base, without repeats", () => {
    expect(codes([f({ type: "amount", currencies: ["INR", "USD"] })])).toEqual([]);
    expect(codes([f({ type: "amount", currencies: ["USD"] })])).toEqual(["currency_missing_base"]);
    expect(codes([f({ type: "amount", currencies: ["INR", "usd"] })])).toEqual(["bad_currency"]);
    expect(codes([f({ type: "amount", currencies: ["INR", "INR"] })])).toEqual([
      "duplicate_currency",
    ]);
    expect(codes([f({ type: "amount", currencies: [] })])).toEqual(["currency_missing_base"]);
  });

  it("allows a threshold basis only on a recurring-capable amount (PRD F2)", () => {
    expect(
      codes([f({ type: "amount", recurring_allowed: true, threshold_basis: "annualised" })]),
    ).toEqual([]);
    expect(codes([f({ type: "amount", threshold_basis: "annualised" })])).toEqual([
      "threshold_basis_without_recurring",
    ]);
    // "the template states which one thresholds evaluate" — never a silent default
    expect(codes([f({ type: "amount", recurring_allowed: true })])).toEqual([
      "threshold_basis_required",
    ]);
    expect(
      codes([f({ type: "amount", recurring_allowed: true, threshold_basis: "yearly" })]),
    ).toEqual(["bad_threshold_basis"]);
  });

  it("holds select options to Slack's limits: 1–100, ≤75 chars, unique", () => {
    expect(codes([f({ type: "select", options: [] })])).toEqual(["select_options"]);
    expect(codes([f({ type: "select" })])).toEqual(["select_options"]);
    expect(
      codes([f({ type: "select", options: Array.from({ length: 101 }, (_, i) => `o${i}`) })]),
    ).toEqual(["select_options"]);
    expect(codes([f({ type: "select", options: ["x".repeat(76)] })])).toEqual(["select_options"]);
    expect(codes([f({ type: "select", options: ["A", "A"] })])).toEqual(["select_options"]);
  });

  it("caps a template at 30 fields (≤3 modal blocks each, 100 per modal)", () => {
    const many = Array.from({ length: 31 }, (_, i) => f({ key: `k${i}`, type: "date" }));
    expect(codes(many)).toEqual(["too_many_fields"]);
    expect(codes(many.slice(0, 30))).toEqual([]);
  });

  it("names the offending field in each error", () => {
    const r = validateFields(
      [f({ key: "ok", type: "date" }), f({ key: "bad", type: "file" })],
      BASE,
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors[0]).toMatchObject({ key: "bad", code: "unknown_type" });
  });
});

describe("amountCurrencies", () => {
  it("defaults to the base currency alone", () => {
    const field = { key: "amount", type: "amount", label: "Amount", required: true } as Field & {
      type: "amount";
    };
    expect(amountCurrencies(field, "INR")).toEqual(["INR"]);
    expect(amountCurrencies({ ...field, currencies: ["INR", "USD"] }, "INR")).toEqual([
      "INR",
      "USD",
    ]);
  });
});
