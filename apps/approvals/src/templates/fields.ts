// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * A template's field definition (PRD F1, D-015): the one source both the Slack
 * modal and the web form render from (packets/S4.md ruling 1). Stored as
 * `templates.fields` / `template_versions.snapshot.fields`. `publish_template`
 * re-checks the structural half in SQL (AP-D-011); this is the full check the
 * server action runs before publishing.
 */

export const FIELD_TYPES = ["short_text", "long_text", "amount", "select", "date", "link"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

interface FieldBase {
  key: string;
  label: string;
  required: boolean;
  help?: string;
}

export type Field =
  | (FieldBase & { type: "short_text" | "long_text"; max_length?: number })
  | (FieldBase & {
      type: "amount";
      /** ISO 4217 codes a requester may use; the workspace base currency alone when absent. */
      currencies?: string[];
      /** A recurring flag shows monthly and annualised figures (PRD F2). */
      recurring_allowed?: boolean;
      /** Which figure thresholds evaluate; required when recurring_allowed. */
      threshold_basis?: "monthly" | "annualised";
    })
  | (FieldBase & { type: "select"; options: string[] })
  | (FieldBase & { type: "date" | "link" });

export type AmountField = Extract<Field, { type: "amount" }>;

export interface FieldError {
  key?: string;
  code: string;
  message: string;
}

// Slack limits the definition must fit (Block Kit reference): label/hint 2000,
// plain_text_input 3000, static_select 100 options of ≤75 chars. 30 fields:
// an amount field can take 3 blocks and a modal holds 100.
export const MAX_FIELDS = 30;
const MAX_LABEL = 2000;
const MAX_TEXT = 3000;
const MAX_OPTIONS = 100;
const MAX_OPTION = 75;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;
const CURRENCY = /^[A-Z]{3}$/;

export function amountCurrencies(field: AmountField, baseCurrency: string): string[] {
  return field.currencies ?? [baseCurrency];
}

export function validateFields(
  input: unknown,
  opts: { baseCurrency: string },
): { ok: true; fields: Field[] } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const fail = (code: string, message: string, key?: string) =>
    errors.push(key === undefined ? { code, message } : { key, code, message });

  if (!Array.isArray(input)) {
    fail("not_an_array", "fields must be a list");
    return { ok: false, errors };
  }
  if (input.length === 0) fail("empty", "a template needs at least one field");
  if (input.length > MAX_FIELDS) fail("too_many_fields", `at most ${MAX_FIELDS} fields`);

  const seen = new Set<string>();
  let amounts = 0;
  for (const raw of input) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail("not_an_object", "each field is an object");
      continue;
    }
    const f = raw as Record<string, unknown>;
    const key = typeof f.key === "string" ? f.key : undefined;

    if (key === undefined || !KEY.test(key)) {
      fail(
        "bad_key",
        "keys are lowercase letters, digits and _ (≤40), starting with a letter",
        key,
      );
    } else if (seen.has(key)) {
      fail("duplicate_key", `key "${key}" is used twice`, key);
    } else {
      seen.add(key);
    }
    if (!(FIELD_TYPES as readonly unknown[]).includes(f.type)) {
      fail("unknown_type", `type must be one of ${FIELD_TYPES.join(", ")}`, key);
      continue;
    }
    if (typeof f.label !== "string" || !f.label.trim() || f.label.length > MAX_LABEL) {
      fail("bad_label", `a label of 1–${MAX_LABEL} characters is required`, key);
    }
    if (typeof f.required !== "boolean") fail("bad_required", "required is true or false", key);
    if (f.help !== undefined && (typeof f.help !== "string" || f.help.length > MAX_LABEL)) {
      fail("bad_help", `help is text of at most ${MAX_LABEL} characters`, key);
    }

    switch (f.type) {
      case "short_text":
      case "long_text":
        if (
          f.max_length !== undefined &&
          !(
            Number.isInteger(f.max_length) &&
            (f.max_length as number) >= 1 &&
            (f.max_length as number) <= MAX_TEXT
          )
        ) {
          fail("bad_max_length", `max_length is 1–${MAX_TEXT}`, key);
        }
        break;
      case "amount": {
        amounts += 1;
        const currencies = f.currencies === undefined ? [opts.baseCurrency] : f.currencies;
        if (
          !Array.isArray(currencies) ||
          !currencies.every((c) => typeof c === "string" && CURRENCY.test(c))
        ) {
          fail("bad_currency", "currencies are ISO 4217 codes such as INR, USD", key);
        } else if (new Set(currencies).size !== currencies.length) {
          fail("duplicate_currency", "a currency is listed twice", key);
        } else if (!currencies.includes(opts.baseCurrency)) {
          fail(
            "currency_missing_base",
            `the workspace base currency ${opts.baseCurrency} must be allowed`,
            key,
          );
        }
        if (f.threshold_basis !== undefined) {
          if (f.recurring_allowed !== true) {
            fail(
              "threshold_basis_without_recurring",
              "a threshold basis only applies to a recurring amount",
              key,
            );
          } else if (f.threshold_basis !== "monthly" && f.threshold_basis !== "annualised") {
            fail("bad_threshold_basis", "threshold_basis is monthly or annualised", key);
          }
        } else if (f.recurring_allowed === true) {
          fail(
            "threshold_basis_required",
            "say whether thresholds evaluate the monthly or annualised figure",
            key,
          );
        }
        break;
      }
      case "select": {
        const o = f.options;
        const ok =
          Array.isArray(o) &&
          o.length >= 1 &&
          o.length <= MAX_OPTIONS &&
          o.every((x) => typeof x === "string" && x.trim() !== "" && x.length <= MAX_OPTION) &&
          new Set(o).size === o.length;
        if (!ok) {
          fail(
            "select_options",
            `1–${MAX_OPTIONS} distinct options of at most ${MAX_OPTION} characters`,
            key,
          );
        }
        break;
      }
    }
  }
  if (amounts > 1) fail("too_many_amount_fields", "a template has at most one amount field");

  return errors.length > 0 ? { ok: false, errors } : { ok: true, fields: input as Field[] };
}

/** validateFields, or throw naming every error code — for renderers, which never draw a bad definition. */
export function requireValidFields(input: unknown, baseCurrency: string): Field[] {
  const r = validateFields(input, { baseCurrency });
  if (!r.ok) {
    throw new Error(
      `invalid field definition: ${r.errors.map((e) => `${e.code}${e.key ? `(${e.key})` : ""}`).join(", ")}`,
    );
  }
  return r.fields;
}
