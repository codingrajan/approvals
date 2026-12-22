// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// AP-E-003 ruling (2026-09-27): the app learns a Slack member only when that
// member touches the app or an admin picks them in Slack — it calls no method
// that enumerates members. `users:read` would permit `users.list`, so this is
// a promise the code keeps, and this probe is its evidence (05 §3, §10).
// Scans the app's non-test source; tests may name a method to forbid it. The
// patterns are assembled from pieces so this file cannot match itself.
const dot = String.raw`\s*\.\s*`;
const FORBIDDEN = [
  ["users", "list"],
  ["users", "lookupByEmail"],
  ["conversations", "members"],
  ["usergroups", "users"],
  ["admin", "users"],
].map(([ns, m]) => ({ name: `${ns}.${m}`, re: new RegExp(`\\b${ns}${dot}${m}\\b`) }));

const APP = path.resolve(__dirname, "../..");
const SKIP_DIRS = new Set(["node_modules", ".next"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|json)$/;
const TEST = /\.test\.(ts|tsx)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SOURCE.test(name) && !TEST.test(name) ? [full] : [];
  });
}

describe("no Slack method that enumerates members (AP-E-003)", () => {
  const files = walk(APP);

  it("scans the Slack client wrapper and the rest of the app source", () => {
    const rel = files.map((f) => path.relative(APP, f));
    expect(rel).toContain(path.join("src", "slack", "users.ts"));
    expect(rel).toContain(path.join("src", "slack", "handler.ts"));
  });

  for (const { name, re } of FORBIDDEN) {
    it(`${name} is called nowhere`, () => {
      const offenders = files
        .filter((f) => re.test(readFileSync(f, "utf8")))
        .map((f) => path.relative(APP, f));
      expect(offenders).toEqual([]);
    });
  }
});
