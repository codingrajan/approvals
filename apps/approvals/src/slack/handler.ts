// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { isValidSlackRequest } from "@slack/bolt";

// The Slack entry point's gate (05 §1): every inbound call — slash command,
// interactivity payload, event — is verified against X-Slack-Signature and
// X-Slack-Request-Timestamp before any handler code runs. Bolt's check
// rejects timestamps outside a five-minute window (05 §9, replay).
//
// S0 scope (packet S0 ruling 2): verify, then ack empty. Routing to Bolt
// listeners, the /approve modal and waitUntil async completion are S1's.
export async function handleSlackRequest(
  req: Request,
  signingSecret: string | undefined,
  nowMilliseconds: number = Date.now(),
): Promise<Response> {
  if (!signingSecret) {
    return new Response("Slack is not configured: SLACK_SIGNING_SECRET is unset.", {
      status: 503,
    });
  }

  const body = await req.text();
  const signature = req.headers.get("x-slack-signature");
  const timestamp = Number(req.headers.get("x-slack-request-timestamp"));
  if (!signature || !Number.isFinite(timestamp)) {
    return new Response(null, { status: 401 });
  }

  const valid = isValidSlackRequest({
    signingSecret,
    body,
    headers: { "x-slack-signature": signature, "x-slack-request-timestamp": timestamp },
    nowMilliseconds,
  });
  if (!valid) {
    return new Response(null, { status: 401 });
  }

  return new Response(null, { status: 200 });
}
