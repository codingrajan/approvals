// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Step clocks (docs/shared/kernel-approvals.md §5; approvals F2 + D-028).
 *
 * A reminder is anchored at the step's open time — the k-th is due at
 * `stepOpenedAt + k·cadence` — and when that instant falls outside the
 * workspace's working hours it is deferred to the next working instant,
 * never advanced. Anchoring at the open (not the previous firing) is what
 * makes an OOO re-route, which does not reopen the step, leave the cadence
 * alone. Pure: every instant is an argument; the zone arithmetic is `Intl`.
 * How many reminders before a step is "stalled" is the product's rule.
 */

export interface WorkingCalendar {
  /** IANA zone the working hours are in (the workspace's). */
  timeZone: string;
  /** ISO weekdays that are working days: 1 = Monday … 7 = Sunday. */
  days: number[];
  /** Local "HH:MM"; `start` inclusive, `end` exclusive. */
  start: string;
  end: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function minutes(hm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hm);
  if (!m) throw new Error(`"${hm}" is not a local HH:MM time`);
  return Number(m[1]) * 60 + Number(m[2]);
}

interface Local {
  y: number;
  m: number;
  d: number;
  weekday: number;
  /** Minutes since local midnight, with seconds as a fraction. */
  minute: number;
}

function local(instant: number, timeZone: string): Local {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return {
    y: Number(get("year")),
    m: Number(get("month")),
    d: Number(get("day")),
    weekday: WEEKDAYS.indexOf(get("weekday")) + 1,
    minute: Number(get("hour")) * 60 + Number(get("minute")) + Number(get("second")) / 60,
  };
}

/** The instant a local wall-clock time names in `timeZone` (offset re-read once, for DST days). */
function instantOf(y: number, m: number, d: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(y, m - 1, d) + minute * MINUTE;
  const offsetAt = (t: number) => {
    const l = local(t, timeZone);
    return Date.UTC(l.y, l.m - 1, l.d) + Math.round(l.minute) * MINUTE - t;
  };
  const first = wall - offsetAt(wall);
  return wall - offsetAt(first);
}

/** The k-th (1-based) reminder of a step opened at `stepOpenedAt`. */
export function reminderDueAt(
  stepOpenedAt: Date,
  cadenceMs: number,
  k: number,
  cal: WorkingCalendar,
): Date {
  if (!Number.isInteger(k) || k < 1) throw new Error("k is the 1-based reminder number");
  if (!(cadenceMs > 0) || !Number.isFinite(cadenceMs)) throw new Error("cadence must be positive");
  if (cal.days.length === 0 || cal.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new Error("a calendar needs at least one working day, 1–7");
  }
  const start = minutes(cal.start);
  const end = minutes(cal.end);
  if (start >= end) throw new Error("working hours start before they end");

  const raw = stepOpenedAt.getTime() + k * cadenceMs;
  const here = local(raw, cal.timeZone);
  if (cal.days.includes(here.weekday) && here.minute >= start && here.minute < end) {
    return new Date(raw);
  }
  // Deferred: the next working day's start — today's, if the day works and it has not begun.
  for (let ahead = 0; ahead <= 7; ahead++) {
    const date = new Date(Date.UTC(here.y, here.m - 1, here.d) + ahead * DAY);
    const weekday = ((date.getUTCDay() + 6) % 7) + 1;
    if (!cal.days.includes(weekday)) continue;
    if (ahead === 0 && here.minute >= start) continue;
    const due = instantOf(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      start,
      cal.timeZone,
    );
    return new Date(Math.max(due, raw));
  }
  throw new Error("unreachable: a calendar with a working day has one within a week");
}
