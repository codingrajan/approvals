// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type AuditEventRow, sealEvent } from "../core/audit";
import {
  type CertificateInput,
  certificateHash,
  certificatePayload,
  renderCertificatePdf,
} from "./certificate";

// A proofline-shaped subject: upload v1 → submit, a named_external approval
// carrying open_note_count (D-028), then a later revocation (D-031).

const T = "00000000-0000-4000-8000-00000000f001";
const S = "00000000-0000-4000-8000-00000000d101";
const V1 = "00000000-0000-4000-8000-00000000b101";
const V2 = "00000000-0000-4000-8000-00000000b102";

/** Pinned after the first render was inspected page by page (packet K2 step 1). */
const GOLDEN_PDF_SHA256 = "9868959265d46bcafb7b322123b0925a81f3c739982a25b65b2b68c380a8e451";

type Draft = Omit<AuditEventRow, "id" | "seq" | "prev_hash" | "this_hash" | "created_at">;

const base = {
  tenant_id: T,
  subject_id: S,
  actor_id: null,
  actor_email: null,
  actor_ip: null,
  actor_ua: null,
  reason: null,
  content_hash: null,
  meta: {},
} as const;

const drafts: Array<[Draft, string]> = [
  [
    {
      ...base,
      version_id: V1,
      action: "submit",
      from_state: null,
      to_state: "in_review",
      actor_kind: "authenticated",
      actor_id: "00000000-0000-4000-8000-00000000a001",
      actor_name: "Meera Iyer (Studio Kiln)",
      actor_email: "meera@studiokiln.example",
    },
    "2026-10-02T09:14:03.120Z",
  ],
  [
    {
      ...base,
      version_id: V1,
      action: "approve",
      from_state: "in_review",
      to_state: "approved",
      actor_kind: "named_external",
      actor_name: "Asha Rao",
      actor_email: "asha@client.example",
      actor_ip: "203.0.113.7",
      actor_ua:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      content_hash: "9b0e2f7c1d4a5e6b8c3f2a1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f",
      meta: {
        open_note_count: 2,
        statement: "I am authorised to approve this artwork for production.",
      },
    },
    "2026-10-02T11:40:59.004Z",
  ],
  [
    {
      ...base,
      version_id: V2,
      action: "proofline:revoke",
      from_state: "approved",
      to_state: "in_review",
      actor_kind: "authenticated",
      actor_id: "00000000-0000-4000-8000-00000000a001",
      actor_name: "Meera Iyer (Studio Kiln)",
      reason: "client signed before the barcode fix",
    },
    "2026-10-03T08:00:00.000Z",
  ],
];

async function chain(): Promise<AuditEventRow[]> {
  const rows: AuditEventRow[] = [];
  for (const [i, [d, at]] of drafts.entries()) {
    const sealed = await sealEvent(d, rows.at(-1) ?? null);
    rows.push({ ...sealed, id: `e${i + 1}`, created_at: at });
  }
  return rows;
}

async function input(over: Partial<CertificateInput> = {}): Promise<CertificateInput> {
  return {
    title: "Proofline sign-off certificate",
    context: [
      ["Workspace", "Studio Kiln"],
      ["Project", "Acme Foods — spring labels"],
      ["Proof", "front-label.pdf"],
    ],
    rows: (await chain()).slice(0, 2),
    decisionSeq: 2,
    ...over,
  };
}

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

describe("certificatePayload — the semantic content, from audit rows", () => {
  it("carries the decision event's full identity snapshot, content hash and meta", async () => {
    const p = await certificatePayload(await input());
    expect(p.decision).toMatchObject({
      seq: 2,
      action: "approve",
      to_state: "approved",
      version_id: V1,
      at: "2026-10-02T11:40:59.004Z",
      actor: {
        kind: "named_external",
        name: "Asha Rao",
        email: "asha@client.example",
        ip: "203.0.113.7",
      },
      content_hash: drafts[1][0].content_hash,
      meta: { open_note_count: 2 },
    });
    expect(p.chain.map((e) => e.seq)).toEqual([1, 2]);
    expect(p.verification).toEqual({ ok: true, subjects: 1, events: 2 });
    expect(p.scope).toMatch(/not notarised/);
  });

  it("renders the chain only through the decision: a later revocation does not change it", async () => {
    const all = await chain();
    const through = await certificatePayload(await input({ rows: all.slice(0, 2) }));
    const later = await certificatePayload(await input({ rows: all }));
    expect(later).toEqual(through);
    expect(await certificateHash(later)).toBe(await certificateHash(through));
  });

  it("row order does not matter", async () => {
    const rows = (await chain()).slice(0, 2).reverse();
    expect(await certificateHash(await certificatePayload(await input({ rows })))).toBe(
      await certificateHash(await certificatePayload(await input())),
    );
  });

  it("an edited row before the decision shows as a broken chain, not a clean certificate", async () => {
    const rows = (await chain()).slice(0, 2);
    rows[0] = { ...rows[0], actor_name: "Someone Else" };
    const p = await certificatePayload(await input({ rows }));
    expect(p.verification).toEqual({ ok: false, subjectId: S, seq: 1, problem: "hash_mismatch" });
  });

  it("refuses rows from more than one subject, and a decision seq that is not there", async () => {
    const rows = await chain();
    const stranger = { ...rows[0], subject_id: "00000000-0000-4000-8000-00000000d999" };
    await expect(certificatePayload(await input({ rows: [...rows, stranger] }))).rejects.toThrow(
      /one subject/,
    );
    await expect(certificatePayload(await input({ decisionSeq: 7 }))).rejects.toThrow(/seq 7/);
  });
});

describe("renderCertificatePdf — deterministic PDF bytes", () => {
  it("is byte-stable: the golden sha256", async () => {
    const pdf = await renderCertificatePdf(await certificatePayload(await input()));
    // sha256 of the file bytes, as `sha256sum certificate.pdf` prints it
    expect(createHash("sha256").update(pdf).digest("hex")).toBe(GOLDEN_PDF_SHA256);
  });

  it("renders the same bytes twice, and after later events exist", async () => {
    const a = await renderCertificatePdf(await certificatePayload(await input()));
    const b = await renderCertificatePdf(
      await certificatePayload(await input({ rows: await chain() })),
    );
    expect(latin1(b)).toBe(latin1(a));
  });

  it("is a well-formed PDF 1.4: every xref offset lands on its object", async () => {
    const s = latin1(await renderCertificatePdf(await certificatePayload(await input())));
    expect(s.startsWith("%PDF-1.4\n")).toBe(true);
    expect(s.endsWith("%%EOF\n")).toBe(true);
    const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(s)?.[1]);
    expect(s.slice(startxref, startxref + 4)).toBe("xref");
    const [, count] = /^xref\n0 (\d+)\n/.exec(s.slice(startxref)) ?? [];
    const entries = s
      .slice(startxref)
      .split("\n")
      .slice(3, 2 + Number(count));
    expect(entries.length).toBe(Number(count) - 1);
    for (const [i, e] of entries.entries()) {
      const offset = Number(e.slice(0, 10));
      expect(s.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    }
    for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
      const start = (m.index ?? 0) + m[0].length;
      expect(s.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe("\nendstream");
    }
  });

  it("prints the signer, the fingerprint, the open-note count and the verification", async () => {
    const s = latin1(await renderCertificatePdf(await certificatePayload(await input())));
    for (const text of [
      "(Asha Rao)",
      "203.0.113.7",
      "9b0e2f7c1d4a5e6b8c3f2a1d0e9f8a7b",
      "open_note_count: 2",
      "Chain verified: 2 events",
      "not notarised",
    ]) {
      expect(s).toContain(text);
    }
    expect(s).not.toContain("proofline:revoke");
  });

  it("a broken chain is printed as broken", async () => {
    const rows = (await chain()).slice(0, 2);
    rows[0] = { ...rows[0], actor_name: "Someone Else" };
    const s = latin1(await renderCertificatePdf(await certificatePayload(await input({ rows }))));
    expect(s).toContain("CHAIN BROKEN at seq 1 \\(hash_mismatch\\)");
  });

  it("escapes PDF string syntax and encodes WinAnsi; anything else prints as its code point", async () => {
    const rows = (await chain()).slice(0, 2);
    const odd = await sealEvent({ ...rows[1], actor_name: "Zoë (Acme) \\ आशा — €5" }, rows[0]);
    const s = latin1(
      await renderCertificatePdf(
        await certificatePayload(
          await input({ rows: [rows[0], { ...odd, id: "e2", created_at: rows[1].created_at }] }),
        ),
      ),
    );
    expect(s).toContain("(Zo\\353 \\(Acme\\) \\\\ [U+0906][U+0936][U+093E] \\227 \\2005)");
  });
});
