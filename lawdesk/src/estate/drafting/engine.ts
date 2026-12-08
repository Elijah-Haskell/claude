// The drafting template engine. A template is a list of blocks (data, written in TypeScript in
// templates/*.ts). expand() resolves conditionals, loops and {{merge|filters}} against a model and
// returns flat blocks of finished text; html.ts and docx.ts render those same blocks, so the
// preview and the Word file always say the same thing.
//
// Text:  "{{client.name}}", "{{gift.amountCents|money}}", "{{children|pl:child:children}}",
//        "{{beneficiary|poss}} share", "{{executors|names}}"   (filters below)
// A value that is missing renders as a visible blank "[________]" and is reported in `missing`,
// so a document never shows "undefined" or "null".

export type Scope = Record<string, any>;
export type When = string | ((s: Scope) => unknown);
export type Text = string | ((s: Scope) => string);

export type Block =
  | { t: "title"; text: Text; sub?: Text }
  | { t: "h"; text: Text }
  | { t: "p"; text: Text; lead?: Text; center?: boolean; indent?: number; bold?: boolean; caps?: boolean; keep?: boolean }
  | { t: "sig"; label: Text; name?: Text; date?: boolean; address?: boolean }
  | { t: "initial"; text: Text; choice?: "include" | "exclude" | null }
  | { t: "placeholder"; cite: string; url: string; what: Text }
  | { t: "note"; text: Text }
  | { t: "break" }
  | { t: "space"; inches: number }
  | { t: "if"; when: When; then: Block[]; else?: Block[] }
  | { t: "each"; of: string | ((s: Scope) => any[]); as: string; body: Block[]; empty?: Block[] };

/** A finished block: every text resolved. */
export type Out =
  | { t: "title"; text: string; sub?: string }
  | { t: "h"; text: string }
  | { t: "p"; text: string; lead?: string; center?: boolean; indent?: number; bold?: boolean; caps?: boolean; keep?: boolean }
  | { t: "sig"; label: string; name?: string; date?: boolean; address?: boolean }
  | { t: "initial"; text: string; choice?: "include" | "exclude" | null }
  | { t: "placeholder"; cite: string; url: string; what: string }
  | { t: "note"; text: string }
  | { t: "break" }
  | { t: "space"; inches: number };

export const BLANK = "[________]";

// ------------------------------------------------------------------ words and numbers

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORD: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };

/** 1234 -> "one thousand two hundred thirty-four" (whole numbers up to the trillions). */
export function numberWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + numberWords(n % 100) : "");
  for (const [size, word] of [
    [1e12, "trillion"],
    [1e9, "billion"],
    [1e6, "million"],
    [1e3, "thousand"],
  ] as [number, string][]) {
    if (n >= size) return numberWords(Math.floor(n / size)) + " " + word + (n % size ? " " + numberWords(n % size) : "");
  }
  return String(n);
}

export function ordinal(n: number): string {
  const w = numberWords(n);
  const parts = w.split(/([ -])/);
  const last = parts.pop()!;
  const o = ORD[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th");
  return parts.join("") + o;
}

const cap = (s: string) => s.replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

/** 1000000 cents -> "$10,000.00" */
export function money(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
}

/** 1000000 cents -> "Ten Thousand Dollars ($10,000.00)" */
export function moneyWords(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const c = cents % 100;
  return `${cap(numberWords(dollars))} Dollar${dollars === 1 ? "" : "s"}${c ? ` and ${c}/100` : ""} (${money(cents)})`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** ["A","B","C"] -> "A, B, and C" */
export function andList(xs: string[], word = "and"): string {
  const a = xs.filter(Boolean);
  if (a.length <= 1) return a[0] ?? "";
  if (a.length === 2) return `${a[0]} ${word} ${a[1]}`;
  return `${a.slice(0, -1).join(", ")}, ${word} ${a[a.length - 1]}`;
}

/** The 105 Kansas counties. */
export const KANSAS_COUNTIES = [
  "Allen", "Anderson", "Atchison", "Barber", "Barton", "Bourbon", "Brown", "Butler", "Chase", "Chautauqua", "Cherokee", "Cheyenne", "Clark", "Clay", "Cloud", "Coffey", "Comanche", "Cowley", "Crawford", "Decatur", "Dickinson", "Doniphan", "Douglas", "Edwards", "Elk", "Ellis", "Ellsworth", "Finney", "Ford", "Franklin", "Geary", "Gove", "Graham", "Grant", "Gray", "Greeley", "Greenwood", "Hamilton", "Harper", "Harvey", "Haskell", "Hodgeman", "Jackson", "Jefferson", "Jewell", "Johnson", "Kearny", "Kingman", "Kiowa", "Labette", "Lane", "Leavenworth", "Lincoln", "Linn", "Logan", "Lyon", "McPherson", "Marion", "Marshall", "Meade", "Miami", "Mitchell", "Montgomery", "Morris", "Morton", "Nemaha", "Neosho", "Ness", "Norton", "Osage", "Osborne", "Ottawa", "Pawnee", "Phillips", "Pottawatomie", "Pratt", "Rawlins", "Reno", "Republic", "Rice", "Riley", "Rooks", "Rush", "Russell", "Saline", "Scott", "Sedgwick", "Seward", "Shawnee", "Sheridan", "Sherman", "Smith", "Stafford", "Stanton", "Stevens", "Sumner", "Thomas", "Trego", "Wabaunsee", "Wallace", "Washington", "Wichita", "Wilson", "Woodson", "Wyandotte",
] as const;

/** "sedgwick county" -> "Sedgwick"; null when it isn't a Kansas county. */
export function kansasCounty(s: unknown): string | null {
  if (s == null) return null;
  const k = String(s).trim().replace(/,?\s*(kansas|ks)$/i, "").trim().replace(/\s+county$/i, "").trim().toLowerCase();
  return KANSAS_COUNTIES.find((c) => c.toLowerCase() === k) ?? null;
}

// ------------------------------------------------------------------ people

export type Pronoun = "he" | "she" | "they";
const PRONOUNS: Record<Pronoun, { subj: string; obj: string; poss: string }> = {
  he: { subj: "he", obj: "him", poss: "his" },
  she: { subj: "she", obj: "her", poss: "her" },
  they: { subj: "they", obj: "them", poss: "their" },
};

/**
 * A pronoun for a person, only when one is stored (person.pronoun). Without one we never guess
 * from a name: the person's name is repeated instead ("Sarah Ortiz's share").
 */
export function pronoun(p: any, form: "subj" | "obj" | "poss"): string {
  const name = p?.name ?? "";
  const pr = p?.pronoun as Pronoun | undefined;
  if (pr && PRONOUNS[pr]) return PRONOUNS[pr][form];
  return form === "poss" ? possessive(name) : name;
}

export const possessive = (name: string) => (!name ? "" : name.endsWith("s") ? `${name}'` : `${name}'s`);

// ------------------------------------------------------------------ resolution

function lookup(scope: Scope, path: string): unknown {
  let cur: any = scope;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

const empty = (v: unknown) => v === undefined || v === null || v === "" || (typeof v === "number" && Number.isNaN(v)) || (Array.isArray(v) && v.length === 0);

type Filter = (v: any, args: string[]) => string;
const FILTERS: Record<string, Filter> = {
  money: (v) => money(Number(v)),
  moneywords: (v) => moneyWords(Number(v)),
  date: (v) => longDate(String(v)),
  upper: (v) => String(v).toUpperCase(),
  lower: (v) => String(v).toLowerCase(),
  words: (v) => numberWords(Number(v)),
  ordinal: (v) => ordinal(Number(v)),
  pct: (v) => {
    const n = Number(v);
    return Number.isInteger(n) ? `${numberWords(n)} percent (${n}%)` : `${n}%`;
  },
  county: (v) => {
    const c = kansasCounty(v);
    return c ? `${c} County, Kansas` : `${String(v)} County`;
  },
  name: (v) => (typeof v === "object" ? String(v?.name ?? "") : String(v)),
  names: (v) => andList((Array.isArray(v) ? v : [v]).map((x) => (typeof x === "object" ? x?.name : String(x)))),
  ornames: (v) => andList((Array.isArray(v) ? v : [v]).map((x) => (typeof x === "object" ? x?.name : String(x))), "or"),
  subj: (v) => pronoun(v, "subj"),
  obj: (v) => pronoun(v, "obj"),
  poss: (v) => pronoun(v, "poss"),
  count: (v) => String(Array.isArray(v) ? v.length : Number(v)),
  /** {{children|pl:child:children}} -> "child" for one, "children" otherwise. */
  pl: (v, [one, many]) => ((Array.isArray(v) ? v.length : Number(v)) === 1 ? one : (many ?? one + "s")),
  /** {{children|countpl:child:children}} -> "one child" / "two children" */
  countpl: (v, [one, many]) => {
    const n = Array.isArray(v) ? v.length : Number(v);
    return `${numberWords(n)} ${n === 1 ? one : (many ?? one + "s")}`;
  },
  stirpes: (v) => (v ? "per stirpes" : ""),
};
export const FILTER_NAMES = Object.keys(FILTERS);

export interface ExpandResult {
  blocks: Out[];
  missing: string[];
}

export class TemplateError extends Error {}

/** Interpolate one string. Missing values become BLANK and are recorded. */
export function interpolate(text: string, scope: Scope, missing: Set<string>): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, expr: string) => {
    const [path, ...filters] = expr.split("|").map((x) => x.trim());
    if (!/^[A-Za-z_$][\w$]*(\.[\w$]+)*$/.test(path)) throw new TemplateError(`Bad merge field {{${expr}}}`);
    let v: any = lookup(scope, path);
    if (empty(v) && !(filters[0]?.startsWith("pl") || filters[0] === "count" || filters[0]?.startsWith("countpl"))) {
      missing.add(path);
      return BLANK;
    }
    if (filters.length === 0) {
      if (typeof v === "object" && v && "name" in v) return String(v.name || BLANK);
      if (typeof v === "object") throw new TemplateError(`{{${expr}}} is a list or record; use a filter such as |names`);
      return String(v);
    }
    for (const f of filters) {
      const [fname, ...args] = f.split(":");
      const fn = FILTERS[fname];
      if (!fn) throw new TemplateError(`Unknown filter "${fname}" in {{${expr}}}`);
      v = fn(v, args);
    }
    const s = String(v);
    if (/\b(undefined|NaN)\b|\[object /.test(s)) {
      missing.add(path);
      return BLANK;
    }
    return s;
  });
}

/**
 * A string text is a template ({{fields}} are filled in). A function's result is literal text and is
 * never scanned for {{...}}, so client data built into it can't act as a template; such functions
 * use scope.$v(value, label) to turn a missing value into a visible blank.
 */
function text(t: Text | undefined, scope: Scope, missing: Set<string>): string | undefined {
  if (t === undefined) return undefined;
  if (typeof t === "function") {
    const s = String(t(scope) ?? "");
    return /\b(undefined|NaN)\b|\[object |\bnull\b/.test(s) ? s.replace(/\b(undefined|NaN|null)\b|\[object [A-Za-z]+\]/g, () => (missing.add("value"), BLANK)) : s;
  }
  return interpolate(t, scope, missing);
}

function truthy(v: unknown) {
  return !empty(v) && v !== false && v !== 0;
}

/** Resolve conditionals, loops and merge fields. */
export function expand(blocks: Block[], model: Scope): ExpandResult {
  const missing = new Set<string>();
  const out: Out[] = [];
  const walk = (bs: Block[], scope: Scope) => {
    for (const b of bs) {
      switch (b.t) {
        case "if": {
          const ok = typeof b.when === "function" ? truthy(b.when(scope)) : truthy(lookup(scope, b.when));
          walk(ok ? b.then : (b.else ?? []), scope);
          break;
        }
        case "each": {
          const list = typeof b.of === "function" ? b.of(scope) : lookup(scope, b.of);
          const xs = Array.isArray(list) ? list : [];
          if (!xs.length && b.empty) walk(b.empty, scope);
          xs.forEach((item, i) => walk(b.body, { ...scope, [b.as]: item, $index: i, $n: i + 1, $first: i === 0, $last: i === xs.length - 1, $count: xs.length }));
          break;
        }
        case "title":
          out.push({ t: "title", text: text(b.text, scope, missing)!, sub: text(b.sub, scope, missing) });
          break;
        case "h":
          out.push({ t: "h", text: text(b.text, scope, missing)! });
          break;
        case "p": {
          const o: Out = { t: "p", text: text(b.text, scope, missing)! };
          if (b.lead) o.lead = text(b.lead, scope, missing);
          for (const k of ["center", "indent", "bold", "caps", "keep"] as const) if (b[k]) (o as any)[k] = b[k];
          if (o.text || o.lead) out.push(o);
          break;
        }
        case "sig":
          out.push({ t: "sig", label: text(b.label, scope, missing)!, name: text(b.name, scope, missing), date: b.date, address: b.address });
          break;
        case "initial":
          out.push({ t: "initial", text: text(b.text, scope, missing)!, choice: b.choice ?? null });
          break;
        case "placeholder":
          out.push({ t: "placeholder", cite: b.cite, url: b.url, what: text(b.what, scope, missing)! });
          break;
        case "note":
          out.push({ t: "note", text: text(b.text, scope, missing)! });
          break;
        default:
          out.push({ ...b } as Out);
      }
    }
  };
  const $v = (v: unknown, label = "value") => {
    if (empty(v)) {
      missing.add(label);
      return BLANK;
    }
    return String(v);
  };
  walk(blocks, { ...model, $v });
  return { blocks: out, missing: [...missing] };
}

/** The text a placeholder block shows: never presented as statute text. */
export const placeholderText = (b: { cite: string; url: string; what: string }) => `[Insert the ${/^K\.S\.A\./.test(b.cite) ? "statutory" : "official"} text of ${b.cite} from ${b.url} before use: ${b.what}]`;

/** Plain text of finished blocks (search, tests). */
export function plainText(blocks: Out[]): string {
  return blocks
    .map((b) => {
      switch (b.t) {
        case "title":
          return b.text + (b.sub ? "\n" + b.sub : "");
        case "h":
          return b.text;
        case "p":
          return (b.lead ? b.lead + " " : "") + b.text;
        case "sig":
          return `______________________________\n${b.name ?? ""}\n${b.label}`;
        case "initial":
          return `____ Include ____ Exclude ${b.text}`;
        case "placeholder":
          return placeholderText(b);
        case "note":
          return `[Attorney note: ${b.text}]`;
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}
