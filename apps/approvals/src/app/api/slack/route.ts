// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { handleSlackRequest } from "@/slack/handler";

// Bolt runs inside route handlers as an HTTP receiver — no socket mode, no
// resident process (04 §2). Node runtime: Bolt's verifier uses node:crypto.
export const runtime = "nodejs";

export async function POST(req: Request): Promise<Response> {
  return handleSlackRequest(req, process.env.SLACK_SIGNING_SECRET);
}
