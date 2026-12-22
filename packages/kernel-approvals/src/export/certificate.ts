// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The decision certificate (kernel §4 exports: "PDF … rendered from these rows
 * + verification of the chain"; proofline F4's sign-off certificate).
 *
 * Two steps, both deterministic:
 *   - `certificatePayload` — the semantic content: the subject's chain *through*
 *     the decision event (a later revocation or new round never changes the
 *     original certificate — D-031), the decision's actor snapshot, content
 *     hash and meta, and `verifyChain` over that prefix. `certificateHash` is
 *     sha256 of its canonical JSON (`jsonbText`).
 *   - `renderCertificatePdf` — PDF 1.4 bytes written here (no dependency):
 *     standard-14 fonts in WinAnsi, no clock, `/ID` derived from the payload
 *     hash, fixed object order. Characters outside WinAnsi print as their code
 *     point, `[U+0906]`, because no font can be embedded without a dependency.
 */
import { type AuditEventRow, type Json, jsonbText, sha256Hex } from "../core/audit";
import { type ChainVerdict, verifyChain } from "./verify";

export interface CertificateInput {
  title: string;
  /** Product context lines, printed under the title in order (e.g. ["Project", "Spring labels"]). */
  context: ReadonlyArray<readonly [string, string]>;
  /** One subject's exported rows, any order. Rows after `decisionSeq` are ignored. */
  rows: readonly AuditEventRow[];
  /** The seq of the event this certificate is for. */
  decisionSeq: number;
}

export interface CertificatePayload {
  [key: string]: Json;
  format: "kernel-certificate/1";
  title: string;
  context: string[][];
  tenant_id: string;
  subject_id: string;
  decision: {
    seq: number;
    action: string;
    from_state: string | null;
    to_state: string | null;
    version_id: string | null;
    at: string;
    actor: {
      kind: string;
      id: string | null;
      name: string;
      email: string | null;
      ip: string | null;
      ua: string | null;
    };
    content_hash: string | null;
    reason: string | null;
    meta: Json;
    this_hash: string;
  };
  chain: Array<{
    seq: number;
    at: string;
    action: string;
    from_state: string | null;
    to_state: string | null;
    version_id: string | null;
    actor: string;
    this_hash: string;
  }>;
  verification: ChainVerdict & { [key: string]: Json };
  scope: string;
}

const SCOPE =
  "Tamper-evident within the issuer's database: each event is sealed server-side into a per-subject " +
  "SHA-256 hash chain and the chain above was recomputed from the rows when this certificate was " +
  "rendered. It is not notarised: no external timestamp authority is involved.";

export async function certificatePayload(input: CertificateInput): Promise<CertificatePayload> {
  const subjects = new Set(input.rows.map((r) => r.subject_id));
  if (subjects.size !== 1) {
    throw new Error(`a certificate covers one subject; the rows carry ${subjects.size}`);
  }
  const prefix = input.rows.filter((r) => r.seq <= input.decisionSeq).sort((a, b) => a.seq - b.seq);
  const d = prefix.find((r) => r.seq === input.decisionSeq);
  if (!d) throw new Error(`no event with seq ${input.decisionSeq} in the rows`);

  return {
    format: "kernel-certificate/1",
    title: input.title,
    context: input.context.map(([label, value]) => [label, value]),
    tenant_id: d.tenant_id,
    subject_id: d.subject_id,
    decision: {
      seq: d.seq,
      action: d.action,
      from_state: d.from_state,
      to_state: d.to_state,
      version_id: d.version_id,
      at: d.created_at,
      actor: {
        kind: d.actor_kind,
        id: d.actor_id,
        name: d.actor_name,
        email: d.actor_email,
        ip: d.actor_ip,
        ua: d.actor_ua,
      },
      content_hash: d.content_hash,
      reason: d.reason,
      meta: d.meta,
      this_hash: d.this_hash,
    },
    chain: prefix.map((r) => ({
      seq: r.seq,
      at: r.created_at,
      action: r.action,
      from_state: r.from_state,
      to_state: r.to_state,
      version_id: r.version_id,
      actor: `${r.actor_name} (${r.actor_kind})`,
      this_hash: r.this_hash,
    })),
    verification: await verifyChain(prefix),
    scope: SCOPE,
  };
}

/** sha256 of the payload's canonical JSON — the byte-stable semantic hash (proofline 04 §4). */
export function certificateHash(p: CertificatePayload): Promise<string> {
  return sha256Hex(jsonbText(p));
}

// ---------------------------------------------------------------------------
// Layout: A4 portrait, one column, fixed line pitch. Courier for data (so
// wrapping is exact), Helvetica for labels, Helvetica-Bold for headings.
// ---------------------------------------------------------------------------

type Font = "F1" | "F2" | "F3"; // Helvetica-Bold, Helvetica, Courier
interface Line {
  font: Font;
  size: number;
  text: string;
  gap?: number;
}

const PAGE_W = 595;
const PAGE_H = 842;
const LEFT = 56;
const TOP = 786;
const BOTTOM = 64;
const PITCH = 13;
/** Characters per line at each font's size (Courier 9pt is exact: 483pt / 5.4pt). */
const WRAP: Record<Font, number> = { F1: 52, F2: 88, F3: 89 };

/** WinAnsiEncoding bytes 0x80–0x9F that are not Latin-1 (PDF 32000 Annex D). */
const WIN_ANSI_HIGH: Record<number, number> = {
  8364: 0x80,
  8218: 0x82,
  402: 0x83,
  8222: 0x84,
  8230: 0x85,
  8224: 0x86,
  8225: 0x87,
  710: 0x88,
  8240: 0x89,
  352: 0x8a,
  8249: 0x8b,
  338: 0x8c,
  381: 0x8e,
  8216: 0x91,
  8217: 0x92,
  8220: 0x93,
  8221: 0x94,
  8226: 0x95,
  8211: 0x96,
  8212: 0x97,
  732: 0x98,
  8482: 0x99,
  353: 0x9a,
  8250: 0x9b,
  339: 0x9c,
  382: 0x9e,
  376: 0x9f,
};

function winAnsiByte(cp: number): number | null {
  if (cp >= 0x20 && cp <= 0x7e) return cp;
  if (cp >= 0xa0 && cp <= 0xff) return cp;
  return WIN_ANSI_HIGH[cp] ?? null;
}

/** Replace what WinAnsi cannot carry by its code point, so every char left has one byte. */
function printable(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    out += winAnsiByte(cp) === null ? `[U+${cp.toString(16).toUpperCase().padStart(4, "0")}]` : ch;
  }
  return out;
}

/** A PDF literal string: WinAnsi bytes as a latin1 JS string, syntax chars escaped. */
function literal(text: string): string {
  let out = "(";
  for (const ch of text) {
    const b = winAnsiByte(ch.codePointAt(0)!)!;
    if (ch === "(" || ch === ")" || ch === "\\") out += `\\${ch}`;
    else if (b > 0x7e) out += `\\${b.toString(8)}`;
    else out += ch;
  }
  return `${out})`;
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let rest = printable(text);
  while (rest.length > width) {
    const cut = rest.lastIndexOf(" ", width);
    const at = cut > width / 2 ? cut : width;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^ /, "");
  }
  out.push(rest);
  return out;
}

function show(v: Json | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  return typeof v === "string" ? v : jsonbText(v);
}

function layout(p: CertificatePayload): Line[] {
  const lines: Line[] = [];
  const add = (font: Font, size: number, text: string, gap = 0) => {
    for (const [i, t] of wrap(text, WRAP[font]).entries()) {
      lines.push({ font, size, text: t, gap: i === 0 ? gap : 0 });
    }
  };
  const heading = (text: string) => add("F1", 11, text, 10);
  const field = (label: string, value: string) => {
    add("F2", 9, label, 2);
    add("F3", 9, value);
  };

  add("F1", 16, p.title);
  for (const [label, value] of p.context) add("F2", 10, `${label}: ${value}`, 4);

  const d = p.decision;
  heading("Decision");
  field("Event", `seq ${d.seq} · ${d.action} · ${show(d.from_state)} -> ${show(d.to_state)}`);
  field("Recorded at (server time)", d.at);
  field("Version", show(d.version_id));
  field("Content hash (SHA-256 of the version decided)", show(d.content_hash));
  if (d.reason !== null) field("Reason", d.reason);

  heading("Decided by");
  field("Name", d.actor.name);
  field("Identity level", d.actor.kind);
  if (d.actor.id !== null) field("Account id", d.actor.id);
  field("Email", show(d.actor.email));
  field("IP address", show(d.actor.ip));
  field("User agent", show(d.actor.ua));

  const meta =
    typeof d.meta === "object" && d.meta !== null && !Array.isArray(d.meta) ? d.meta : null;
  if (meta && Object.keys(meta).length > 0) {
    heading("Recorded with the decision");
    for (const k of Object.keys(meta).sort()) add("F3", 9, `${k}: ${show(meta[k])}`, 2);
  } else if (typeof d.meta === "string" && d.meta !== "{}") {
    heading("Recorded with the decision");
    add("F3", 9, d.meta, 2);
  }

  heading("Audit chain");
  field("Subject", p.subject_id);
  for (const e of p.chain) {
    add(
      "F3",
      9,
      `#${e.seq}  ${e.at}  ${e.action}  ${show(e.from_state)} -> ${show(e.to_state)}`,
      4,
    );
    add("F3", 9, `    by ${e.actor}`);
    add("F3", 9, `    version ${show(e.version_id)}`);
    add("F3", 9, `    hash ${e.this_hash}`);
  }

  heading("Verification");
  const v = p.verification;
  add(
    "F3",
    9,
    v.ok
      ? `Chain verified: ${v.events} events, every hash recomputed and linked from genesis.`
      : `CHAIN BROKEN at seq ${v.seq} (${v.problem}) — this record does not verify.`,
    2,
  );
  add("F2", 9, p.scope, 6);
  add("F2", 8, `Tenant ${p.tenant_id} · ${p.format}`, 6);
  return lines;
}

/** Vertical distance from the previous line's baseline to this one's. */
function step(l: Line): number {
  return PITCH + (l.gap ?? 0) + (l.size > 12 ? 8 : 0);
}

function paginate(lines: Line[]): Line[][] {
  // Same arithmetic as pageContent: a page's first line sits at TOP, each later one a step below.
  // A heading keeps its first line with it (no heading alone at a page foot).
  const pages: Line[][] = [[]];
  let y = TOP;
  for (const [i, l] of lines.entries()) {
    const page = pages.at(-1)!;
    if (page.length > 0) {
      y -= step(l);
      const next = lines[i + 1];
      const orphan = l.font === "F1" && next !== undefined && y - step(next) < BOTTOM;
      if (y < BOTTOM || orphan) {
        pages.push([l]);
        y = TOP;
        continue;
      }
    }
    page.push(l);
  }
  return pages;
}

function pageContent(lines: Line[], n: number, of: number, footer: string): string {
  const ops: string[] = [];
  let y = TOP;
  for (const [i, l] of lines.entries()) {
    if (i > 0) y -= step(l);
    ops.push(`BT /${l.font} ${l.size} Tf ${LEFT} ${y} Td ${literal(l.text)} Tj ET`);
  }
  ops.push(`BT /F2 8 Tf ${LEFT} 40 Td ${literal(`${footer} · page ${n} of ${of}`)} Tj ET`);
  return ops.join("\n");
}

/** `2026-10-02T11:40:59.004Z` → `D:20261002114059Z`; null when the stamp does not parse. */
function pdfDate(at: string): string | null {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  return `D:${new Date(t).toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
}

export async function renderCertificatePdf(p: CertificatePayload): Promise<Uint8Array> {
  const hash = await certificateHash(p);
  const pages = paginate(layout(p));
  const footer = `payload sha256 ${hash}`;

  // Object numbers: 1 catalog, 2 pages, 3–5 fonts, 6 info, then (page, content) pairs.
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${7 + i * 2} 0 R`).join(" ");
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  for (const base of ["Helvetica-Bold", "Helvetica", "Courier"]) {
    objects.push(`<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding >>`);
  }
  const created = pdfDate(p.decision.at);
  objects.push(
    `<< /Title ${literal(printable(p.title))} /Producer (@newideas/kernel-approvals certificate 1)${
      created ? ` /CreationDate (${created})` : ""
    } >>`,
  );
  for (const [i, lines] of pages.entries()) {
    const content = pageContent(lines, i + 1, pages.length, footer);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${8 + i * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }

  // Latin1 throughout: every char below is one byte (literal() emits octal escapes above 0x7e).
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  const id = hash.slice(0, 32);
  out +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R /ID [<${id}> <${id}>] >>\n` +
    `startxref\n${xref}\n%%EOF\n`;

  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}
