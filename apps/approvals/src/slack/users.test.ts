// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it, vi } from "vitest";
import { lookupSlackUser } from "./users";

// 05 §3: users:read resolves a Slack user id to a display name — lookup by id,
// never a directory read. The token is passed in; this module never reads env.
const TOKEN = "test-bot-value";

function fakeFetch(body: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body)));
}

const user = (profile: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  ok: true,
  user: { id: "U07PNAIR0", name: "priya", real_name: "Priya Nair (real)", profile, ...extra },
});

describe("lookupSlackUser", () => {
  it("calls users.info for exactly the id, with the bot token as bearer", async () => {
    const f = fakeFetch(user({ display_name: "Priya" }));
    await lookupSlackUser("U07PNAIR0", { token: TOKEN, fetch: f });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://slack.com/api/users.info?user=U07PNAIR0");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(init?.method ?? "GET").toBe("GET");
  });

  it("never reads the directory (no users.list, no other method)", async () => {
    const f = fakeFetch(user({ display_name: "Priya" }));
    await lookupSlackUser("U07PNAIR0", { token: TOKEN, fetch: f });
    for (const [url] of f.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/slack\.com\/api\/users\.info\?/);
      expect(String(url)).not.toContain("users.list");
    }
  });

  it("prefers the profile display name, then the real name, then the handle", async () => {
    const r1 = await lookupSlackUser("U07PNAIR0", {
      token: TOKEN,
      fetch: fakeFetch(user({ display_name: "Priya", real_name: "Priya Nair" })),
    });
    expect(r1).toEqual({ slackUserId: "U07PNAIR0", displayName: "Priya", deleted: false });
    const r2 = await lookupSlackUser("U07PNAIR0", {
      token: TOKEN,
      fetch: fakeFetch(user({ display_name: "", real_name: "Priya Nair" })),
    });
    expect(r2.displayName).toBe("Priya Nair");
    const r3 = await lookupSlackUser("U07PNAIR0", {
      token: TOKEN,
      fetch: fakeFetch({ ok: true, user: { id: "U07PNAIR0", name: "priya", profile: {} } }),
    });
    expect(r3.displayName).toBe("priya");
  });

  it("reports a deactivated member (02 §7: departed users never block silently)", async () => {
    const r = await lookupSlackUser("U07PNAIR0", {
      token: TOKEN,
      fetch: fakeFetch(user({ display_name: "Priya" }, { deleted: true })),
    });
    expect(r.deleted).toBe(true);
  });

  it("throws on a Slack error instead of inventing a name", async () => {
    await expect(
      lookupSlackUser("U07PNAIR0", {
        token: TOKEN,
        fetch: fakeFetch({ ok: false, error: "user_not_found" }),
      }),
    ).rejects.toThrow(/user_not_found/);
  });

  it("refuses an id that is not a Slack user id before calling anything", async () => {
    const f = fakeFetch(user({ display_name: "x" }));
    for (const bad of ["", "u07pnair0", "U07&user=U1", "C0123456"]) {
      await expect(lookupSlackUser(bad, { token: TOKEN, fetch: f })).rejects.toThrow(/user id/);
    }
    expect(f).not.toHaveBeenCalled();
  });
});
