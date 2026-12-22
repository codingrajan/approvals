// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// 05 §7 / §10: the Supabase service-role key and the Slack bot token are named
// only by server code under src/app/api/ — never in an RSC page, a component,
// or anything a client bundle could reach. Names are assembled from pieces so
// this file does not match itself.
const SERVER_ONLY = ["SUPABASE_SERVICE_ROLE" + "_KEY", "SLACK_BOT" + "_TOKEN"];
const APP = path.resolve(__dirname, "../..");
const ALLOWED_DIR = path.join(APP, "src", "app", "api") + path.sep;
const SKIP_DIRS = new Set(["node_modules", ".next"]);
const SCANNED = /\.(ts|tsx|js|jsx|mjs|cjs|json)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : SCANNED.test(name) ? [full] : [];
  });
}

describe("server-only keys are confined to src/app/api/", () => {
  const files = walk(APP);

  it("scans the app's source (a scan of nothing proves nothing)", () => {
    expect(files.some((f) => f.endsWith(path.join("src", "app", "page.tsx")))).toBe(true);
  });

  for (const key of SERVER_ONLY) {
    it(`${key} appears nowhere outside src/app/api/`, () => {
      const offenders = files
        .filter((f) => !f.startsWith(ALLOWED_DIR))
        .filter((f) => readFileSync(f, "utf8").includes(key))
        .map((f) => path.relative(APP, f));
      expect(offenders).toEqual([]);
    });
  }
});
