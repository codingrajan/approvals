// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type Field, amountCurrencies, requireValidFields } from "./fields";

/**
 * The Slack request modal (02 §4 M1) built from a published template version.
 * Block ids are `f:<key>` (plus `:currency` / `:recurring` for the amount's
 * extra controls) so S6 can read `view.state.values` back by key.
 */

export interface TemplateVersion {
  templateId: string;
  version: number;
  name: string;
  fields: Field[];
}

const text = (t: string) => ({ type: "plain_text" as const, text: t });
const option = (t: string) => ({ text: text(t), value: t });
const TITLE_MAX = 24;

function title(name: string) {
  return name.length <= TITLE_MAX ? name : `${name.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

function inputBlock(
  blockId: string,
  label: string,
  optional: boolean,
  element: object,
  help?: string,
) {
  return {
    type: "input",
    block_id: blockId,
    optional,
    label: text(label),
    ...(help ? { hint: text(help) } : {}),
    element: { action_id: "value", ...element },
  };
}

function blocksFor(f: Field, baseCurrency: string): object[] {
  const id = `f:${f.key}`;
  const optional = !f.required;
  switch (f.type) {
    case "short_text":
    case "long_text":
      return [
        inputBlock(
          id,
          f.label,
          optional,
          {
            type: "plain_text_input",
            multiline: f.type === "long_text",
            ...(f.max_length ? { max_length: f.max_length } : {}),
          },
          f.help,
        ),
      ];
    case "select":
      return [
        inputBlock(
          id,
          f.label,
          optional,
          { type: "static_select", options: f.options.map(option) },
          f.help,
        ),
      ];
    case "date":
      return [inputBlock(id, f.label, optional, { type: "datepicker" }, f.help)];
    case "link":
      return [inputBlock(id, f.label, optional, { type: "url_text_input" }, f.help)];
    case "amount": {
      const currencies = amountCurrencies(f, baseCurrency);
      const single = currencies.length === 1;
      const out: object[] = [
        inputBlock(
          id,
          single ? `${f.label} (${currencies[0]})` : f.label,
          optional,
          { type: "number_input", is_decimal_allowed: true, min_value: "0.01" },
          f.help,
        ),
      ];
      if (!single) {
        out.push(
          inputBlock(`${id}:currency`, "Currency", optional, {
            type: "static_select",
            options: currencies.map(option),
            initial_option: option(baseCurrency),
          }),
        );
      }
      if (f.recurring_allowed) {
        out.push(
          inputBlock(
            `${id}:recurring`,
            "Recurring",
            true,
            {
              type: "checkboxes",
              options: [{ text: text("Recurring — monthly"), value: "monthly" }],
            },
            f.threshold_basis === "annualised"
              ? "Approval limits apply to the annualised total."
              : "Approval limits apply to the monthly amount.",
          ),
        );
      }
      return out;
    }
  }
}

export function modalFor(template: TemplateVersion, baseCurrency: string) {
  const fields = requireValidFields(template.fields, baseCurrency);
  return {
    type: "modal" as const,
    callback_id: "approvals.request",
    private_metadata: JSON.stringify({
      template_id: template.templateId,
      version: template.version,
    }),
    title: text(title(template.name)),
    submit: text("Submit"),
    close: text("Cancel"),
    blocks: fields.flatMap((f) => blocksFor(f, baseCurrency)),
  };
}
