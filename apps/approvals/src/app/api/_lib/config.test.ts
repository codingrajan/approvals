// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { integrationStatus } from "./config";

describe("integrationStatus", () => {
  it("reports every integration not configured on an empty environment", () => {
    expect(integrationStatus({}).every((s) => !s.configured)).toBe(true);
  });

  it("needs every key of an integration, not just one", () => {
    const slack = (env: Record<string, string>) =>
      integrationStatus(env).find((s) => s.label === "Slack")!.configured;
    expect(slack({ SLACK_SIGNING_SECRET: "x" })).toBe(false);
    expect(slack({ SLACK_SIGNING_SECRET: "x", ["SLACK_BOT" + "_TOKEN"]: "y" })).toBe(true);
  });
});
