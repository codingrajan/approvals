// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  type ActionRequest,
  type MachineDef,
  type MachineSubject,
  type VersionBase,
  revoke,
} from "./machine";

// D-031 revocation: the decision round is reopened on a NEW version with the SAME
// content; the decided version is never written (proofline F4, `proofline:revoke`).

type St = "in_review" | "changes_requested" | "approved";
type Ac = "approve" | "request_changes";

const DEF: MachineDef<St, Ac, string, never, MachineSubject<St>, ActionRequest<Ac>> = {
  base: { in_review: "open", changes_requested: "returned", approved: "decided" },
  actions: {
    approve: { to: "approved", auditAction: "approve", needsReason: false },
    request_changes: { to: "changes_requested", auditAction: "return", needsReason: true },
  },
};

interface Ver extends VersionBase {
  fileKey: string;
}

/** A fresh decided v4 per use: a writer that mutates its input must not be able to poison the next case. */
function v4(): Ver {
  return {
    id: "v4",
    seq: 4,
    supersedesVersionId: "v3",
    contentHash: "sha-of-artwork",
    fileKey: "originals/v4.pdf",
  };
}

const approved = { state: "approved" as St, currentVersionId: "v4" };

describe("revoke — supersession with unchanged content (D-031)", () => {
  it("mints v5 with the same content, pointing at the decided v4, and reopens on it", () => {
    expect(
      revoke(DEF, approved, v4(), {
        id: "v5",
        reason: "  signed the wrong file  ",
        auditAction: "proofline:revoke",
      }),
    ).toEqual({
      ok: true,
      version: {
        id: "v5",
        seq: 5,
        supersedesVersionId: "v4",
        contentHash: "sha-of-artwork",
        fileKey: "originals/v4.pdf",
      },
      from: "approved",
      to: "in_review",
      auditAction: "proofline:revoke",
      reason: "signed the wrong file",
    });
  });

  it("the decided version is never written", () => {
    const frozen = Object.freeze(v4());
    expect(() =>
      revoke(DEF, approved, frozen, { id: "v5", reason: "r", auditAction: "proofline:revoke" }),
    ).not.toThrow();
    expect(frozen).toEqual(v4());
    const current = v4();
    const r = revoke(DEF, approved, current, {
      id: "v5",
      reason: "r",
      auditAction: "proofline:revoke",
    });
    expect(current).toEqual(v4());
    expect(r.ok && r.version).not.toBe(current);
  });

  it.each<St>(["in_review", "changes_requested"])(
    "only a DECIDED round can be revoked — %s is refused",
    (state) => {
      expect(
        revoke(DEF, { state, currentVersionId: "v4" }, v4(), {
          id: "v5",
          reason: "r",
          auditAction: "proofline:revoke",
        }),
      ).toEqual({
        ok: false,
        code: "not_decided",
        message: `only a decided version can be revoked; this one is ${state}`,
      });
    },
  );

  it("a reason is required", () => {
    for (const reason of [undefined, null, "", "  "]) {
      expect(
        revoke(DEF, approved, v4(), { id: "v5", reason, auditAction: "proofline:revoke" }),
      ).toEqual({
        ok: false,
        code: "reason_required",
        message: "a reason is required to revoke",
      });
    }
  });

  it("only the subject's current version can be revoked (no forks)", () => {
    expect(
      revoke(DEF, { state: "approved", currentVersionId: "v6" }, v4(), {
        id: "v5",
        reason: "r",
        auditAction: "proofline:revoke",
      }),
    ).toEqual({
      ok: false,
      code: "not_current",
      message: "v4 is not the subject's current version (v6)",
    });
  });

  it("the audit action must be product-namespaced (§6), else it is a programming error", () => {
    for (const auditAction of ["revoke", "reject", ":revoke", "proofline:"]) {
      expect(() => revoke(DEF, approved, v4(), { id: "v5", reason: "r", auditAction })).toThrow(
        /namespaced/,
      );
    }
  });

  it("a definition with no single OPEN-mapped state cannot say where a revocation reopens", () => {
    const twoOpen = { ...DEF, base: { ...DEF.base, changes_requested: "open" as const } };
    expect(() =>
      revoke(twoOpen, approved, v4(), { id: "v5", reason: "r", auditAction: "proofline:revoke" }),
    ).toThrow(/exactly one OPEN/);
  });
});
