// Small parsers shared by the importers: money to integer cents (never through floats),
// dates to yyyy-mm-dd, and account numbers to their last four digits.

/** "$1,234.56", "(1,234.56)", "-1234.5", "1.2K"? (no) -> cents, or null when it isn't an amount. */
export function parseCents(raw: unknown): number | null {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s || s === "--" || s === "-" || /^n\/?a$/i.test(s)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) (neg = true), (s = s.slice(1, -1));
  s = s.replace(/^[A-Z]{3}\s+/, "").replace(/\s*(USD)$/i, "");
  if (s.startsWith("-")) (neg = !neg), (s = s.slice(1));
  s = s.replace(/^\$\s*/, "");
  if (s.startsWith("-")) (neg = !neg), (s = s.slice(1));
  s = s.replace(/,/g, "").replace(/\s+/g, "");
  if (s.endsWith("CR")) s = s.slice(0, -2);
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const whole = Number(m[1]);
  const fracStr = (m[2] ?? "").padEnd(3, "0");
  let cents = whole * 100 + Number(fracStr.slice(0, 2));
  if (Number(fracStr[2]) >= 5) cents += 1; // round half up on the third decimal
  if (!Number.isSafeInteger(cents)) return null;
  return neg ? -cents : cents;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
function valid(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** "10/31/2026", "2026-10-31", "October 31, 2026", "Oct 31 2026", "31 October 2026" -> "2026-10-31". */
export function parseDate(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(s);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(s);
  if (m) {
    const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (mi >= 0) return valid(+m[3], mi + 1, +m[2]);
  }
  m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/.exec(s);
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return valid(+m[3], mi + 1, +m[1]);
  }
  return null;
}

/** Every date found in a piece of text, in order. */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  const re = /\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2})|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b/gi;
  for (const m of text.matchAll(re)) {
    const d = parseDate(m[1]);
    if (d) out.push(d);
  }
  return out;
}

/** Last four digits of an account number ("XXXX-XXXX-1234", "****5678", "12345678"). */
export function acctLast4(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}
