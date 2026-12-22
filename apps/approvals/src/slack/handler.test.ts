// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { handleSlackRequest } from "./handler";

// Not a real secret: short, fixed, test-only (secrets-audit scans every file).
const SECRET = "s0-test-signing";
const NOW_MS = Date.UTC(2026, 8, 26, 12, 0, 0);
const NOW_S = Math.floor(NOW_MS / 1000);

function sign(body: string, ts: number, secret = SECRET): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;
}

function slackRequest(body: string, headers: Record<string, string>): Request {
  return new Request("https://approvals.test/api/slack", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
}

const BODY = "command=%2Fapprove&team_id=T0000000A&user_id=UA0000001&trigger_id=1.2.3";

describe("handleSlackRequest — signature gate before any handler (05 §1)", () => {
  it("answers 503 not configured when no signing secret is set", async () => {
    const res = await handleSlackRequest(slackRequest(BODY, {}), undefined, NOW_MS);
    expect(res.status).toBe(503);
    expect(await res.text()).toMatch(/not configured/i);
  });

  it("acks a correctly signed, fresh request with an empty 200", async () => {
    const req = slackRequest(BODY, {
      "x-slack-signature": sign(BODY, NOW_S),
      "x-slack-request-timestamp": String(NOW_S),
    });
    const res = await handleSlackRequest(req, SECRET, NOW_MS);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("refuses a request signed with another secret", async () => {
    const req = slackRequest(BODY, {
      "x-slack-signature": sign(BODY, NOW_S, "someone-else"),
      "x-slack-request-timestamp": String(NOW_S),
    });
    expect((await handleSlackRequest(req, SECRET, NOW_MS)).status).toBe(401);
  });

  it("refuses a body altered after signing", async () => {
    const req = slackRequest(`${BODY}&amount=1`, {
      "x-slack-signature": sign(BODY, NOW_S),
      "x-slack-request-timestamp": String(NOW_S),
    });
    expect((await handleSlackRequest(req, SECRET, NOW_MS)).status).toBe(401);
  });

  it("refuses a validly signed replay older than five minutes (05 §9)", async () => {
    const old = NOW_S - 6 * 60;
    const req = slackRequest(BODY, {
      "x-slack-signature": sign(BODY, old),
      "x-slack-request-timestamp": String(old),
    });
    expect((await handleSlackRequest(req, SECRET, NOW_MS)).status).toBe(401);
  });

  it("refuses a request with no signature headers", async () => {
    expect((await handleSlackRequest(slackRequest(BODY, {}), SECRET, NOW_MS)).status).toBe(401);
  });
});
