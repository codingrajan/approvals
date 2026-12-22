// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as audit from "./audit";
import * as chain from "./chain";

// §3/§6: "the kernel package must keep the chain evaluator and audit-log writer
// importable without the rest of the schema". Walk each entry's runtime import
// graph (type-only imports are erased) and pin it.

const SRC = fileURLToPath(new URL("..", import.meta.url));

function runtimeGraph(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/^(?:import|export)\s+(type\s+)?[^;]*?from\s+"(\.[^"]+)";/gms)) {
      if (m[1]) continue;
      visit(join(dirname(file), `${m[2]}.ts`));
    }
  };
  visit(join(SRC, entry));
  return [...seen].map((f) => relative(SRC, f)).sort();
}

describe("the narrow entry points", () => {
  it("/chain reaches only the evaluator and the clock", () => {
    expect(runtimeGraph("entries/chain.ts")).toEqual([
      "core/chain.ts",
      "core/clock.ts",
      "entries/chain.ts",
    ]);
  });

  it("/audit reaches only the audit core, the uuid boundary, the store seam and the verifier", () => {
    expect(runtimeGraph("entries/audit.ts")).toEqual([
      "core/audit.ts",
      "core/uuid.ts",
      "entries/audit.ts",
      "export/verify.ts",
      "store/index.ts",
    ]);
  });

  it("exports what a partial consumer needs, and nothing of the machine", () => {
    expect(Object.keys(chain).sort()).toEqual(["evaluateChain", "reminderDueAt"]);
    expect(Object.keys(audit).sort()).toEqual([
      "appendToChain",
      "asUuid",
      "auditDraft",
      "canonicalString",
      "memoryAuditLog",
      "sealEvent",
      "verifyChain",
    ]);
  });

  it("package.json maps the two subpaths to these files", () => {
    const pkg = JSON.parse(readFileSync(join(SRC, "../package.json"), "utf8"));
    expect(pkg.exports["./chain"]).toBe("./src/entries/chain.ts");
    expect(pkg.exports["./audit"]).toBe("./src/entries/audit.ts");
  });
});
