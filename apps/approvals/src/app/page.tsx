// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { integrationStatus } from "@/app/api/_lib/config";

// S0 status sheet: what this deployment can and cannot do yet, stated plainly
// (standing rule 7 — a missing key renders "not configured", never a mock).
// Rendered per request so the rows reflect the deployment's real environment.
export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <main className="mx-auto max-w-[640px] px-4 py-16">
      <header className="border-b border-[var(--border-strong)] pb-6">
        <p className="mono text-[13px] text-[var(--text-tertiary)]">APPROVALS · STATUS</p>
        <h1 className="mt-2 text-[20px] font-semibold leading-7">Not yet taking requests</h1>
        <p className="mt-2 text-[16px] leading-6 text-[var(--text-secondary)]">
          Taking requests is not built. Connecting the services below does not change that.
        </p>
      </header>
      <dl className="divide-y divide-[var(--border-default)]">
        {integrationStatus().map(({ label, configured }) => (
          <div key={label} className="flex items-baseline justify-between py-4">
            <dt className="text-[16px]">{label}</dt>
            <dd
              className={`mono text-[13px] ${
                configured ? "text-[var(--green-700)]" : "text-[var(--text-tertiary)]"
              }`}
            >
              {configured ? "configured" : "not configured"}
            </dd>
          </div>
        ))}
      </dl>
    </main>
  );
}
