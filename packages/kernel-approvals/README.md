# kernel-approvals

The rules behind an approval process, in TypeScript with no runtime dependencies, plus the matching PostgreSQL audit table.
Created by [Rajan Agarwal](https://github.com/codingrajan).

## What it does

| Part | Import | Use |
|---|---|---|
| States | `@newideas/kernel-approvals` | Which action is allowed from which state, including replacing or revoking a decided version |
| Chains | `@newideas/kernel-approvals/chain` | Multi-step approval, parallel approvers, amount limits and delegates |
| Audit log | `@newideas/kernel-approvals/audit`, `/store` | Events where each one carries a hash of the one before |
| Checking | `@newideas/kernel-approvals/export` | Finds a changed or missing event in an exported log, and builds certificate data |
| Database | `sql/audit_events.v1.sql` | The same audit log as a PostgreSQL table and trigger, producing the same hashes |

## Example

```ts
import { evaluateChain } from "@newideas/kernel-approvals/chain";

const policy = {
  kind: "chain" as const,
  steps: [
    { seats: [{ approver: "asha" }] },
    { seats: [{ approver: "finance" }], when: { atLeast: 50000 } },
  ],
};

evaluateChain(policy, 60000, [{ kind: "approve", step: 0, seat: 0, by: "asha" }]);
// → open, waiting for "finance" on step 1
```

## Limits

- **Tamper-evident, not tamper-proof.** The check finds an edited or removed event in the middle of a log. It cannot tell
  that the newest events were cut off, or that someone with full database access rewrote the whole log.
- It does not send reminders, store files or show any screens.
- It is not published to npm. The package is TypeScript source, so your build must compile it. Plain Node.js
  cannot run it directly; a bundler or Vitest can.

## Test it

```bash
pnpm --filter @newideas/kernel-approvals test
```

Spec: [docs/shared/kernel-approvals.md](../../docs/shared/kernel-approvals.md).

## Licence and credit

Copyright 2026 Rajan Agarwal, [Apache-2.0](../../LICENSE). See [how to credit](../../CREDITS.md).
