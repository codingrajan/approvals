# What was tested

These checks ran on 22 December 2026 in a fresh copy of this repository, on one Apple Silicon Mac with no service keys. They
show that the code does what its own tests expect, not that it works with real files, accounts or users.

| Check | Result |
|---|---|
| Unit tests (`pnpm test`) | 118 passed, plus 121 for the approvals package |
| Database checks (`pnpm test:db`, PostgreSQL 16) | 283 passed |
| Install, lint and build | Passed |
| `gitleaks` scan for secrets | None found |

There are no browser tests.

## Not tested

- A live Slack, Google, Supabase or Resend account
- Windows
- Real users, or an outside security review
