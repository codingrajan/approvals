// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Slack member lookup — `users.info` by id, nothing else (05 §3: users:read
 * resolves a Slack user id to a display name; no directory reads). The bot
 * token is passed in by the server route that holds it; this module never
 * reads the environment (05 §7 confinement).
 */

export interface SlackMember {
  slackUserId: string;
  displayName: string;
  /** Deactivated in Slack — 02 §7: departed users never block silently. */
  deleted: boolean;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/;

interface UsersInfoResponse {
  ok: boolean;
  error?: string;
  user?: {
    id: string;
    name?: string;
    real_name?: string;
    deleted?: boolean;
    profile?: { display_name?: string; real_name?: string };
  };
}

export async function lookupSlackUser(
  slackUserId: string,
  deps: { token: string; fetch: FetchLike },
): Promise<SlackMember> {
  if (!SLACK_USER_ID.test(slackUserId)) {
    throw new Error(`not a Slack user id: "${slackUserId}"`);
  }
  const res = await deps.fetch(
    `https://slack.com/api/users.info?user=${encodeURIComponent(slackUserId)}`,
    { method: "GET", headers: { authorization: `Bearer ${deps.token}` } },
  );
  const body = (await res.json()) as UsersInfoResponse;
  if (!body.ok || !body.user) {
    throw new Error(`users.info failed: ${body.error ?? `HTTP ${res.status}`}`);
  }
  const u = body.user;
  const displayName =
    [u.profile?.display_name, u.profile?.real_name, u.real_name, u.name]
      .map((s) => s?.trim())
      .find((s) => s) ?? slackUserId;
  return { slackUserId, displayName, deleted: u.deleted === true };
}
