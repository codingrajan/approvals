// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type WorkingCalendar, reminderDueAt } from "./clock";

// A fake clock: every instant is explicit; nothing here reads Date.now().

const H = 3_600_000;
const IST: WorkingCalendar = {
  timeZone: "Asia/Kolkata",
  days: [1, 2, 3, 4, 5],
  start: "09:00",
  end: "18:00",
};
const NYC: WorkingCalendar = { ...IST, timeZone: "America/New_York" };

const at = (iso: string) => new Date(iso);

describe("reminderDueAt — anchored at step open, deferred into working hours (approvals F2, D-028)", () => {
  it("a due time inside working hours is exactly open + k·cadence", () => {
    // Mon 2026-10-05 10:00 IST = 04:30Z; +48h = Wed 10:00 IST
    expect(reminderDueAt(at("2026-10-05T04:30:00Z"), 48 * H, 1, IST).toISOString()).toBe(
      "2026-10-07T04:30:00.000Z",
    );
  });

  it("a Friday-evening request does not die over the weekend: Sunday's due defers to Monday 09:00", () => {
    // Fri 2026-10-09 17:00 IST = 11:30Z; +48h = Sun 17:00 IST → Mon 09:00 IST = 03:30Z
    expect(reminderDueAt(at("2026-10-09T11:30:00Z"), 48 * H, 1, IST).toISOString()).toBe(
      "2026-10-12T03:30:00.000Z",
    );
  });

  it("the k-th reminder is anchored at the step's open, not at the previous (deferred) firing", () => {
    // raw #2 = Tue 17:00 IST, inside hours — not Mon 09:00 + 48h
    expect(reminderDueAt(at("2026-10-09T11:30:00Z"), 48 * H, 2, IST).toISOString()).toBe(
      "2026-10-13T11:30:00.000Z",
    );
  });

  it("end of day is exclusive; before start defers to that day's start", () => {
    // raw = Tue 18:00 IST exactly → Wed 09:00 IST
    expect(reminderDueAt(at("2026-10-05T12:30:00Z"), 24 * H, 1, IST).toISOString()).toBe(
      "2026-10-07T03:30:00.000Z",
    );
    // raw = Tue 08:59 IST → Tue 09:00 IST
    expect(reminderDueAt(at("2026-10-05T03:29:00Z"), 24 * H, 1, IST).toISOString()).toBe(
      "2026-10-06T03:30:00.000Z",
    );
  });

  it("a zone that changes offset over the weekend defers to Monday 09:00 local (DST starts 2026-03-08)", () => {
    // Fri 2026-03-06 17:30 EST = 22:30Z; +48h = Sun → Mon 2026-03-09 09:00 EDT = 13:00Z
    expect(reminderDueAt(at("2026-03-06T22:30:00Z"), 48 * H, 1, NYC).toISOString()).toBe(
      "2026-03-09T13:00:00.000Z",
    );
    // and the week DST ends: Fri 2026-10-30 17:30 EDT = 21:30Z → Mon 2026-11-02 09:00 EST = 14:00Z
    expect(reminderDueAt(at("2026-10-30T21:30:00Z"), 48 * H, 1, NYC).toISOString()).toBe(
      "2026-11-02T14:00:00.000Z",
    );
  });

  it("refuses a calendar or schedule it cannot honour", () => {
    const open = at("2026-10-05T04:30:00Z");
    expect(() => reminderDueAt(open, 48 * H, 0, IST)).toThrow(/k/);
    expect(() => reminderDueAt(open, 0, 1, IST)).toThrow(/cadence/);
    expect(() => reminderDueAt(open, H, 1, { ...IST, days: [] })).toThrow(/working day/);
    expect(() => reminderDueAt(open, H, 1, { ...IST, start: "18:00", end: "09:00" })).toThrow(
      /start/,
    );
    expect(() => reminderDueAt(open, H, 1, { ...IST, timeZone: "Mars/Olympus" })).toThrow();
  });
});

function isWorking(d: Date, cal: WorkingCalendar): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: cal.timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  const hm = `${get("hour")}:${get("minute")}`;
  return cal.days.includes(day) && hm >= cal.start && hm < cal.end;
}

describe("property — deferred, never advanced", () => {
  it("over 3000 seeded opens/cadences in three zones: due ≥ raw, due is working time, raw-in-hours is kept", () => {
    let a = 7;
    const r = () => {
      a = (Math.imul(a, 1103515245) + 12345) >>> 0;
      return a / 4294967296;
    };
    const zones: WorkingCalendar[] = [
      IST,
      NYC,
      { timeZone: "Europe/London", days: [1, 2, 3, 4, 5, 6], start: "08:30", end: "17:15" },
    ];
    for (let i = 0; i < 3000; i++) {
      const cal = zones[i % zones.length];
      const open = new Date(Date.UTC(2026, 0, 1) + Math.floor(r() * 365 * 24 * 60) * 60_000);
      const cadence = (1 + Math.floor(r() * 96)) * H;
      const k = 1 + Math.floor(r() * 3);
      const raw = open.getTime() + k * cadence;
      const due = reminderDueAt(open, cadence, k, cal);
      expect(due.getTime(), `case ${i}`).toBeGreaterThanOrEqual(raw);
      expect(isWorking(due, cal), `case ${i} ${due.toISOString()}`).toBe(true);
      if (isWorking(new Date(raw), cal)) expect(due.getTime()).toBe(raw);
      expect(due.getTime() - raw).toBeLessThan(8 * 24 * H);
    }
  });
});
