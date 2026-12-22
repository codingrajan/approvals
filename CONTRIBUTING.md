# Contributing

Bug reports, fixes and improvements are welcome. This is a personal project, so replies may be slow.

## Before you open a pull request

```bash
pnpm install
pnpm lint
pnpm test
pnpm build
```

If you changed a database migration, also run the database tests. They need PostgreSQL 16 on your `PATH`, and create and
delete their own temporary database:

```bash
pnpm test:db
```

- Add a test that fails without your change.
- Use made-up data only. See [SECURITY.md](SECURITY.md).
- Add these two lines to the top of new source files, with your own name if you wrote the file:

  ```ts
  // SPDX-License-Identifier: Apache-2.0
  // Copyright 2026 Your Name
  ```

Under section 5 of the [LICENSE](LICENSE), what you contribute is licensed under Apache-2.0 unless you say otherwise.

## Codes in the comments

Comments contain codes such as `D-050` or `04 §4`. [docs/REFERENCE-CODES.md](docs/REFERENCE-CODES.md) explains them.
