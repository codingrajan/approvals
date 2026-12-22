// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// 05 §3: three scopes, each justified, nothing else — asserted against the
// manifest the Slack app is created from, not against prose.
const manifest = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../slack/manifest.json"), "utf8"),
) as {
  oauth_config: { scopes: { bot?: string[]; user?: string[] } };
  settings: { socket_mode_enabled?: boolean; interactivity?: { is_enabled?: boolean } };
};

describe("slack/manifest.json", () => {
  it("requests exactly commands, chat:write, users:read as bot scopes", () => {
    expect([...(manifest.oauth_config.scopes.bot ?? [])].sort()).toEqual([
      "chat:write",
      "commands",
      "users:read",
    ]);
  });

  it("requests no user-token scopes at all", () => {
    expect(manifest.oauth_config.scopes.user ?? []).toEqual([]);
  });

  it("never asks for history, files or email beyond the three", () => {
    const all = JSON.stringify(manifest.oauth_config.scopes);
    for (const forbidden of ["history", "files:", "users:read.email", "channels:read"]) {
      expect(all).not.toContain(forbidden);
    }
  });

  it("runs over HTTP, never socket mode (04 §2)", () => {
    expect(manifest.settings.socket_mode_enabled).toBe(false);
    expect(manifest.settings.interactivity?.is_enabled).toBe(true);
  });
});
