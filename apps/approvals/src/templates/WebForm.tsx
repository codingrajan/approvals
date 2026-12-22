// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { TemplateVersion } from "./blockkit";
import { type Field, amountCurrencies, requireValidFields } from "./fields";

/**
 * The web form for a published template version (02 §2; 03 §5 WebFormPage):
 * one column at 640px, labels above, "(optional)" said in words, hints tied to
 * their control, and a plain POST so it works without JavaScript. Input names
 * are the field keys (`<key>.currency` / `<key>.recurring` for the amount's
 * extra controls, present only when the definition allows them; a single
 * allowed currency is implied, as in the modal) — the same keys the Slack
 * modal's block ids carry. Visual
 * polish and pixel evidence are S14's.
 */

const controlClass =
  "mt-2 block w-full border border-[var(--border-strong)] bg-white px-3 py-2 text-[16px] rounded-[2px] focus:outline-2 focus:outline-[var(--focus-ring)]";

function Label({ field, suffix }: { field: Field; suffix?: string }) {
  return (
    <label htmlFor={`f-${field.key}`} className="block text-[16px] font-semibold">
      {`${field.label}${suffix ?? ""}${field.required ? "" : " (optional)"}`}
    </label>
  );
}

function Control({ field, baseCurrency }: { field: Field; baseCurrency: string }) {
  const id = `f-${field.key}`;
  const common = {
    id,
    name: field.key,
    required: field.required,
    "aria-describedby": field.help ? `${id}-hint` : undefined,
    className: controlClass,
  };
  switch (field.type) {
    case "short_text":
      return <input type="text" {...common} maxLength={field.max_length} />;
    case "long_text":
      return <textarea rows={5} {...common} maxLength={field.max_length} />;
    case "select":
      return (
        <select {...common} defaultValue="">
          <option value="" disabled>
            Choose…
          </option>
          {field.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    case "date":
      return <input type="date" {...common} />;
    case "link":
      return <input type="url" {...common} placeholder="https://" />;
    case "amount": {
      const currencies = amountCurrencies(field, baseCurrency);
      return (
        <>
          <input type="number" {...common} inputMode="decimal" min="0.01" step="0.01" />
          {currencies.length === 1 ? null : (
            <select
              name={`${field.key}.currency`}
              aria-label="Currency"
              defaultValue={baseCurrency}
              className={controlClass}
            >
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
          {field.recurring_allowed ? (
            <label className="mt-3 flex items-center gap-2 text-[16px]">
              <input type="checkbox" name={`${field.key}.recurring`} value="monthly" />
              Recurring — monthly
            </label>
          ) : null}
        </>
      );
    }
  }
}

export function WebForm({
  template,
  baseCurrency,
  action,
}: {
  template: TemplateVersion;
  baseCurrency: string;
  action: string;
}) {
  const fields = requireValidFields(template.fields, baseCurrency);
  return (
    <form method="post" action={action} className="max-w-[640px]">
      <input type="hidden" name="template_version" value={template.version} />
      {fields.map((f) => {
        const single = f.type === "amount" && amountCurrencies(f, baseCurrency).length === 1;
        return (
          <div key={f.key} className="mb-6">
            <Label
              field={f}
              suffix={single ? ` (${amountCurrencies(f as never, baseCurrency)[0]})` : undefined}
            />
            {f.help ? (
              <p id={`f-${f.key}-hint`} className="mt-1 text-[14px] text-[var(--text-secondary)]">
                {f.help}
              </p>
            ) : null}
            <Control field={f} baseCurrency={baseCurrency} />
          </div>
        );
      })}
      <button
        type="submit"
        className="rounded-[2px] bg-[var(--accent)] px-4 py-2 text-[16px] font-semibold text-white hover:bg-[var(--stamp-800)]"
      >
        Submit request
      </button>
    </form>
  );
}
