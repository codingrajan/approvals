// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  type Actor,
  type AuditLog,
  asUuid,
  auditDraft,
  memoryAuditLog,
  verifyChain,
} from "./audit";
import { type ChainAction, type ChainPolicy, evaluateChain } from "./chain";

// A consumer that stores NO subject or version rows (kernel §3, wholesalelists):
// Shopify owns the order; the app keeps an approval_rules chain, a held order's
// recorded acts (held_orders.chain_state) and the kernel audit log — nothing else.
// Everything below imports only the two narrow entry points.

const SHOP = asUuid("7C0F3E2A-1B4D-4E5F-8A9B-0C1D2E3F4A5B"); // shops.id surrogate (D-040), given upper-case
const RULES: ChainPolicy = {
  kind: "chain",
  steps: [
    { seats: [{ approver: "buyer-lead@acme.example" }] },
    {
      seats: [{ approver: "finance@acme.example", delegate: "controller@acme.example" }],
      when: { atLeast: 5000 },
    },
  ],
};

interface HeldOrder {
  id: ReturnType<typeof asUuid>;
  amount: number;
  actions: ChainAction[];
}

const approver = (email: string): Actor & { id: null } => ({
  kind: "named_external",
  id: null,
  name: email.split("@")[0],
  email,
  ip: "198.51.100.4",
  ua: "fixture/1",
});

function label(s: ReturnType<typeof evaluateChain>): string {
  if (!("status" in s)) throw new Error(s.message);
  return s.status === "open" ? "pending" : s.status; // held_orders.status vocabulary
}

/** The app's act handler: evaluate the whole chain with the new act; write the audit event only if it is legal. */
async function act(log: AuditLog, order: HeldOrder, a: ChainAction) {
  const before = evaluateChain(RULES, order.amount, order.actions);
  const after = evaluateChain(RULES, order.amount, [...order.actions, a]);
  if (!("status" in after)) return after;
  await log.append(
    auditDraft({
      tenantId: SHOP,
      subjectId: order.id,
      versionId: null, // orders don't version (§2)
      action: a.kind,
      fromState: label(before),
      toState: label(after),
      actor: approver(a.by),
      meta: { step: a.step, seat: a.seat, ...(a.kind === "delegate" && a.to ? { to: a.to } : {}) },
    }),
  );
  order.actions.push(a);
  return after;
}

describe("wholesalelists-shaped consumer: chain evaluation + audit, no subject rows", () => {
  it("walks a held order to approved through a delegation; the log alone verifies", async () => {
    const log = memoryAuditLog();
    const order: HeldOrder = {
      id: asUuid("5e1d2c3b-4a59-4687-9b0a-1c2d3e4f5a6b"),
      amount: 7200,
      actions: [],
    };

    expect(
      await act(log, order, { kind: "approve", step: 0, seat: 0, by: "buyer-lead@acme.example" }),
    ).toMatchObject({ status: "open", step: 1 });
    expect(
      await act(log, order, { kind: "delegate", step: 1, seat: 0, by: "finance@acme.example" }),
    ).toMatchObject({ pending: [{ seat: 0, holder: "controller@acme.example" }] });
    expect(
      await act(log, order, { kind: "approve", step: 1, seat: 0, by: "controller@acme.example" }),
    ).toMatchObject({ status: "approved" });

    const rows = await log.list(order.id);
    expect(rows.map((r) => [r.seq, r.action, r.from_state, r.to_state])).toEqual([
      [1, "approve", "pending", "pending"],
      [2, "delegate", "pending", "pending"],
      [3, "approve", "pending", "approved"],
    ]);
    expect(rows.every((r) => r.tenant_id === "7c0f3e2a-1b4d-4e5f-8a9b-0c1d2e3f4a5b")).toBe(true);
    expect(rows.every((r) => r.version_id === null)).toBe(true);
    expect(await verifyChain(rows)).toEqual({ ok: true, subjects: 1, events: 3 });
  });

  it("a refused act writes nothing", async () => {
    const log = memoryAuditLog();
    const order: HeldOrder = {
      id: asUuid("5e1d2c3b-4a59-4687-9b0a-1c2d3e4f5a6c"),
      amount: 800,
      actions: [],
    };
    expect(
      await act(log, order, { kind: "approve", step: 0, seat: 0, by: "intern@acme.example" }),
    ).toMatchObject({ ok: false, code: "not_holder", at: 0 });
    expect(await log.list(order.id)).toEqual([]);
    expect(order.actions).toEqual([]);
    // below the finance threshold the chain is one step
    expect(
      await act(log, order, { kind: "approve", step: 0, seat: 0, by: "buyer-lead@acme.example" }),
    ).toMatchObject({ status: "approved", route: [0] });
    expect(await log.list(order.id)).toHaveLength(1);
  });

  it("a shop domain cannot reach the tenant column", () => {
    expect(() => asUuid("acme-wholesale.myshopify.com")).toThrow(/uuid/);
    expect(() =>
      auditDraft({
        // @ts-expect-error — a plain string is not a Uuid
        tenantId: "acme-wholesale.myshopify.com",
        subjectId: asUuid("5e1d2c3b-4a59-4687-9b0a-1c2d3e4f5a6b"),
        versionId: null,
        action: "approve",
        fromState: "pending",
        toState: "approved",
        actor: approver("buyer-lead@acme.example"),
      }),
    ).toThrow(/uuid/);
  });
});
