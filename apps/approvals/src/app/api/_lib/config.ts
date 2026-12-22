// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
// Which integrations this deployment has keys for — booleans only, never a
// value. Lives under app/api/ because it names the server-only keys, which
// 05 §7/§10 confine here (src/security/confinement.test.ts).
const INTEGRATIONS: { label: string; keys: string[] }[] = [
  { label: "Slack", keys: ["SLACK_SIGNING_SECRET", "SLACK_BOT_TOKEN"] },
  { label: "Database", keys: ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] },
  { label: "Admin sign-in", keys: ["GOOGLE_OAUTH_CLIENT_ID"] },
  { label: "Email", keys: ["RESEND_API_KEY"] },
];

export function integrationStatus(
  env: Record<string, string | undefined> = process.env,
): { label: string; configured: boolean }[] {
  return INTEGRATIONS.map(({ label, keys }) => ({
    label,
    configured: keys.every((k) => Boolean(env[k])),
  }));
}
