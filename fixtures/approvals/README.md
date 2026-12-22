# fixtures/approvals

Hand-written JSON (no generator yet — nothing derives from it). The shapes follow
`docs/approvals/04-architecture.md` §4 columns; `templates.json` `fields` follow
`apps/approvals/src/templates/fields.ts` (S4); `routes` stay provisional until S5 fixes their shape.
`apps/approvals/src/fixtures/fixtures.test.ts` asserts every property listed below.

| file | what it carries | why |
|---|---|---|
| `workspaces.json` | one workspace, base INR, Asia/Kolkata working hours, `manager_fallback_person_id` = Kavya Iyer | the named fallback (PRD F2) |
| `people.json` | six people; Anita Verma's manager is herself; Dev Kapoor has none | the self-resolving edge publish validation flags, and the missing manager that resolves to the fallback (D-028) |
| `templates.json` | Spend request (all six field types across the set, cost centre + GL line, amount in INR or USD, recurring, ₹50,000 threshold on the annualised figure — `threshold_basis` on the amount field since S4), PTO request, Content sign-off (one parallel step) | the three shipped templates (PRD F1); the fallback is never a seat |
| `requests.json` | APR-0146 ₹18,000 one-off; APR-0147 USD 1,200/month recurring, FX 83.42 frozen on 2026-09-10 (₹1,00,104/month, ₹12,01,248/year) | the non-base row with frozen rate + date S19 renders (D-028); both chains stamped "manager map as at 2026-09-09" |

Names, vendors and domains are invented (`.example` TLD).
