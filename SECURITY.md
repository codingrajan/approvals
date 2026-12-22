# Security

## Report a vulnerability

Use **Security → Report a vulnerability** on this repository's GitHub page. Please do not open a public issue for it.
Describe how to reproduce the problem and what an attacker could do. This is a personal project, so there is no
guaranteed response time.

## Never share real data here

Do not put real requests, employee names, Slack exports, tokens or keys in an issue, pull request
or discussion. Replace names and numbers with made-up ones first.

## What has not been done

Approvals has not had an outside security review or run in production. The database access rules have automated tests
against a temporary local PostgreSQL, but not against a live service. Do your own review before you store anyone's data.
