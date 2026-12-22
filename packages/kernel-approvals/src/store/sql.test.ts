// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The SQL side is copied, never generated (EXECUTION §2.3): consumers paste the
// asset into their 0001 migration verbatim. These tests pin the asset to its two
// sources — the frozen §4 block and the seal the golden vector was taken from.

const root = (p: string) => fileURLToPath(new URL(`../../../../${p}`, import.meta.url));
const asset = readFileSync(
  fileURLToPath(new URL("../../sql/audit_events.v1.sql", import.meta.url)),
  "utf8",
);
const doc = readFileSync(root("docs/shared/kernel-approvals.md"), "utf8");
const app = readFileSync(root("apps/approvals/supabase/migrations/0001_init.sql"), "utf8");

/** Lines from the one starting `first` through the one starting `last`, inclusive, exactly as written. */
function block(text: string, first: string, last: string): string {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.startsWith(first));
  const to = lines.findIndex((l, i) => i >= from && l.startsWith(last));
  if (from < 0 || to < 0) throw new Error(`block ${first} … ${last} not found`);
  return lines.slice(from, to + 1).join("\n");
}

const TABLE = [
  "create table audit_events (",
  "create unique index on audit_events (subject_id, seq);",
] as const;
const SEAL = [
  "create function audit_events_seal() returns trigger",
  "  for each row execute function audit_events_seal();",
] as const;

describe("sql/audit_events.v1.sql — the frozen audit schema as a versioned asset", () => {
  it("carries the §4 audit_events block byte for byte", () => {
    expect(block(asset, ...TABLE)).toBe(block(doc, ...TABLE));
  });

  it("matches the app's 0001 seal function and trigger byte for byte", () => {
    expect(block(asset, ...SEAL)).toBe(block(app, ...SEAL));
  });

  it("keeps the belt-and-braces REVOKE (§4: no UPDATE, no DELETE)", () => {
    expect(asset).toContain("\nrevoke update, delete on audit_events from public;\n");
  });

  it("names its version in the header", () => {
    expect(asset.split("\n", 1)[0]).toBe("-- @newideas/kernel-approvals audit_events v1");
  });

  it("is what the package's ./sql export resolves to", () => {
    const require = createRequire(import.meta.url);
    const resolved = require.resolve("@newideas/kernel-approvals/sql");
    expect(readFileSync(resolved, "utf8")).toBe(asset);
  });
});
