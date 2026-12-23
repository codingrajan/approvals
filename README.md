# Approvals

The groundwork for a Slack app that sends requests through an approval chain. Created by
[Rajan Agarwal](https://github.com/codingrajan).

> **This is not a working Slack app.** The Slack address checks that a call really came from Slack, then replies without
> doing anything. The only page is a status sheet. Use this as a starting point.

## What is built

- **Request templates:** spend, time off and content sign-off, with six field types. One definition produces both the Slack
  form and a web form.
- **Approval routes:** steps by amount band, managers, named people and delegates, with code that turns them into a
  [`kernel-approvals`](packages/kernel-approvals) chain. Nothing runs those chains yet.
- **Route checks, only partly connected:** when a template is published, the database checks that each route is complete and
  names people from the same workspace. A fuller checker, `validateRoutes` in `apps/approvals/src/chains/routes.ts`, is
  written and tested, but nothing calls it yet.
- **People:** managers and out-of-office delegates
- **Database:** tables, access rules that separate workspaces, unchangeable published templates and a hash-chained audit log
- **Slack request signature check**, and a manifest asking for only `commands`, `chat:write` and `users:read`

## What is not built

Submitting a request, approving in Slack or by email, reminders, admin screens, sign-in and billing. Adding keys does not
turn any of these on.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer and [pnpm](https://pnpm.io) 11.

```bash
git clone https://github.com/codingrajan/approvals.git
cd approvals
pnpm install
pnpm dev
```

Open <http://localhost:3000> for the status sheet. `apps/approvals/.env.example` lists the planned keys.

## Test it

```bash
pnpm test         # unit tests
pnpm test:db      # database rules; needs PostgreSQL 16
```

[docs/VERIFICATION.md](docs/VERIFICATION.md) lists what was tested before release and what was not.

## Where things are

| Folder | Contents |
|---|---|
| `apps/approvals/src/templates` | Template fields, Slack form and web form |
| `apps/approvals/src/chains` | Route checks and conversion to an approval chain |
| `apps/approvals/src/people`, `apps/approvals/src/slack`, `apps/approvals/src/security` | People rules, Slack entry point, safety tests |
| `apps/approvals/supabase/migrations` | Database tables, access rules and functions |

## Documentation

- [Architecture](docs/approvals/04-architecture.md) and [security and privacy](docs/approvals/05-security-privacy.md): the working
  specs, including parts that were never built
- [Approvals package](packages/kernel-approvals/README.md): the shared approval rules and audit log, usable alone
- [What was tested](docs/VERIFICATION.md)
- [Codes in the comments](docs/REFERENCE-CODES.md), such as `D-050` and `04 §4`
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

## Licence and credit

Copyright 2026 Rajan Agarwal. Licensed under the [Apache License 2.0](LICENSE). You may use, change and sell it, including in
closed-source products. The software comes with no warranty.

**If you distribute this code or something built from it, you must** include the [LICENSE](LICENSE), keep the copyright lines
in the source files, include the attribution in [NOTICE](NOTICE), and say which files you changed.

**If you only run it as a hosted service, please credit it anyway:**

> Built with [Approvals](https://github.com/codingrajan/approvals) by [Rajan Agarwal](https://github.com/codingrajan).

[CREDITS.md](CREDITS.md) explains this in full. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists what belongs to
others.

## Related projects

- [IMS Desk](https://github.com/codingrajan/ims-desk): GST invoice matching worklist
- [Proofline](https://github.com/codingrajan/proofline): design proofs through private links
- [Motionchart](https://github.com/codingrajan/motionchart): animated charts exported as video
- [WholesaleLists](https://github.com/codingrajan/wholesalelists): wholesale price lists for Shopify
