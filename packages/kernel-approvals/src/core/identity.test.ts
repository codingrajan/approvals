// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { captureNamedExternal } from "./identity";

const FULL = {
  name: "  Asha Rao ",
  email: " Asha@Client.example ",
  ip: "203.0.113.7",
  ua: "Mozilla/5.0 (X11; Linux x86_64)",
};

describe("captureNamedExternal — the zero-login identity (kernel §2)", () => {
  it("snapshots name, email, IP and UA, trimmed; no account id", () => {
    expect(captureNamedExternal(FULL)).toEqual({
      ok: true,
      actor: {
        kind: "named_external",
        id: null,
        name: "Asha Rao",
        email: "Asha@Client.example",
        ip: "203.0.113.7",
        ua: "Mozilla/5.0 (X11; Linux x86_64)",
      },
    });
  });

  it("an IPv6 address is captured as given", () => {
    expect(captureNamedExternal({ ...FULL, ip: "2001:db8::7" })).toMatchObject({
      ok: true,
      actor: { ip: "2001:db8::7" },
    });
  });

  it.each(["name", "email", "ip", "ua"] as const)(
    "a missing or blank %s is refused, never a blank snapshot",
    (field) => {
      for (const value of [undefined, null, "", "   "]) {
        expect(captureNamedExternal({ ...FULL, [field]: value })).toEqual({
          ok: false,
          code: "capture_incomplete",
          message: `a named_external action needs ${field}`,
        });
      }
    },
  );

  it("an email without a shape is refused", () => {
    for (const email of ["asha", "asha@", "@client.example", "a sha@client.example"]) {
      expect(captureNamedExternal({ ...FULL, email })).toMatchObject({
        ok: false,
        code: "capture_invalid",
      });
    }
  });

  it("an IP Postgres `inet` would refuse, or a network instead of a host, is refused", () => {
    for (const ip of ["300.1.1.1", "10.0.0", "10.0.0.1/8", "not-an-ip", "::1::2"]) {
      expect(captureNamedExternal({ ...FULL, ip })).toMatchObject({
        ok: false,
        code: "capture_invalid",
      });
    }
  });
});
