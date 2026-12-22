// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { asUuid } from "./uuid";

describe("asUuid — the kernel's uuid columns at the boundary (D-040)", () => {
  it("returns the canonical lowercase text Postgres renders (and the seal hashes)", () => {
    expect(asUuid("3F2504E0-4F89-11D3-9A0C-0305E82C3301")).toBe(
      "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
    );
    expect(asUuid("00000000-0000-4000-8000-00000000f001")).toBe(
      "00000000-0000-4000-8000-00000000f001",
    );
  });

  it("refuses what is not a hyphenated uuid — a shop domain above all", () => {
    for (const v of [
      "acme-wholesale.myshopify.com",
      "",
      "3f2504e04f8911d39a0c0305e82c3301",
      "{3f2504e0-4f89-11d3-9a0c-0305e82c3301}",
      "3f2504e0-4f89-11d3-9a0c-0305e82c330",
      "3f2504e0-4f89-11d3-9a0c-0305e82c3301 ",
      "g f2504e0-4f89-11d3-9a0c-0305e82c3301",
    ]) {
      expect(() => asUuid(v), v).toThrow(/uuid/);
    }
  });
});
