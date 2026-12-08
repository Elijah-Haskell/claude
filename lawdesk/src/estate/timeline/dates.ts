// Date arithmetic for the estate timeline. Dates are "YYYY-MM-DD" strings handled in UTC
// (see src/dates.ts).
//
// Calendar months: "six months after the date of death" lands on the same day of the month six
// months later. When that month is shorter (Aug 31 + 6 months), the period ends on the last day of
// the shorter month (Feb 28, or Feb 29 in a leap year). This is the usual way to count months and it
// gives the earlier, safer date. It is a Lawdesk convention, not a quoted rule: a lawyer must review it.
//
// Weekend and holiday roll-forward happens only where a rule says so:
//   - IRS returns and payments (IRC 7503): when the last day falls on a Saturday, Sunday or legal
//     holiday, the act is timely on the next day that is none of those. Treas. Reg. 301.7503-1(b)
//     counts legal holidays in the District of Columbia, so DC Emancipation Day (April 16) counts too.
//   - Kansas probate deadlines are NOT moved. Whether K.S.A. 60-206 time computation applies to a
//     probate deadline was not verified, so the timeline shows the unmoved (earlier) date and, when it
//     falls on a weekend or Kansas legal holiday, a note saying so.

import { type ISODate, addDays, isISODate, isWeekend } from "../../dates.ts";
import { federalStatutoryHolidays, legalHolidays } from "../../deadlines/holidays.ts";

export { addDays, isISODate };

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (y: number, m: number, d: number): ISODate => `${y}-${pad(m)}-${pad(d)}`;
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const yearOf = (s: ISODate) => Number(s.slice(0, 4));

/** s + n calendar months (n may be negative). Day-of-month is clamped to the end of a shorter month. */
export function addMonths(s: ISODate, n: number): ISODate {
  if (!isISODate(s)) throw new Error(`Not a valid date: ${s}`);
  const [y, m, d] = s.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return ymd(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** Add a {months, days} offset: months first, then days. */
export function addOffset(s: ISODate, months = 0, days = 0): ISODate {
  return addDays(months ? addMonths(s, months) : s, days);
}

export const laterOf = (...ds: (ISODate | null | undefined)[]): ISODate | null => ds.filter(Boolean).reduce<ISODate | null>((m, d) => (!m || d! > m ? d! : m), null);
export const earlierOf = (...ds: (ISODate | null | undefined)[]): ISODate | null => ds.filter(Boolean).reduce<ISODate | null>((m, d) => (!m || d! < m ? d! : m), null);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "Nov 2, 2026" */
export const fmt = (s: ISODate | null | undefined) => (s ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}` : "");
export const dayName = (s: ISODate) => DAYS[new Date(s + "T00:00:00Z").getUTCDay()];

/** "6 months", "30 days", "4 months and 15 days" */
export function offsetText(months = 0, days = 0): string {
  const parts: string[] = [];
  if (months) parts.push(months % 12 === 0 && months >= 12 ? `${months / 12} year${months === 12 ? "" : "s"}` : `${months} month${months === 1 ? "" : "s"}`);
  if (days) parts.push(`${days} day${days === 1 ? "" : "s"}`);
  return parts.join(" and ") || "0 days";
}

// ------------------------------------------------------------------ IRS (IRC 7503)

/** A Saturday holiday is observed on the Friday before and a Sunday one on the Monday after (DC practice). */
function observed(d: ISODate): ISODate {
  const wd = new Date(d + "T00:00:00Z").getUTCDay();
  return wd === 6 ? addDays(d, -1) : wd === 0 ? addDays(d, 1) : d;
}

const irsCache = new Map<number, Set<ISODate>>();
/** Legal holidays in the District of Columbia for a year: the federal list plus DC Emancipation Day, each as observed. */
export function irsHolidays(year: number): Set<ISODate> {
  let s = irsCache.get(year);
  if (!s) {
    s = new Set<ISODate>();
    for (const hd of [...federalStatutoryHolidays(year), { date: ymd(year, 4, 16), name: "DC Emancipation Day", sources: [] }]) {
      s.add(hd.date);
      s.add(observed(hd.date));
    }
    irsCache.set(year, s);
  }
  return s;
}

export const isIrsHoliday = (d: ISODate) => irsHolidays(yearOf(d)).has(d) || irsHolidays(yearOf(d) + 1).has(d);

/** IRC 7503: the next day that is not a Saturday, Sunday or DC legal holiday. */
export function irsRoll(d: ISODate): ISODate {
  let cur = d;
  while (isWeekend(cur) || isIrsHoliday(cur)) cur = addDays(cur, 1);
  return cur;
}

// ------------------------------------------------------------------ Kansas court days

/** Why a date isn't a court business day in Kansas ("Saturday", "Christmas Day"), or null. */
export function kansasNonCourtDay(d: ISODate): string | null {
  if (isWeekend(d)) return dayName(d);
  try {
    const hd = legalHolidays(yearOf(d)).find((x) => x.date === d);
    return hd ? hd.name : null;
  } catch {
    return null; // year outside the holiday list's range
  }
}

/** The next Kansas court business day on or after d. */
export function nextCourtDay(d: ISODate): ISODate {
  let cur = d;
  for (let i = 0; i < 14 && kansasNonCourtDay(cur); i++) cur = addDays(cur, 1);
  return cur;
}
