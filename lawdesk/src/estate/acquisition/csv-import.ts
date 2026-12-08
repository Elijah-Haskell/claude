// CSV import of accounts, assets and debts, with column mapping and presets for common exports.
//
//   generic    any sheet with columns like Name/Account, Institution, Type, Balance/Value
//   networth   net-worth / account-list exports from budgeting apps (Empower, Mint, Monarch
//              and similar): one row per account with an account type and a balance
//   positions  brokerage "positions" exports (Fidelity, Schwab and similar): one row per
//              holding; rows are added up into one proposal per account
//
// Presets only choose which column names to look for; staff can override any column.

import { parseCsv, parseCsvRecords, type CsvTable } from "../../clio_import/csv.ts";
import type { Proposal } from "./proposals.ts";
import { acctLast4, parseCents, parseDate } from "./money.ts";

export const CSV_FIELDS = ["description", "institution", "type", "value", "accountNumber", "owner", "asOf", "notes", "symbol", "quantity"] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
export type Mapping = Partial<Record<CsvField, string>>;

export const PRESETS: Record<string, { label: string; hint: string; synonyms: Partial<Record<CsvField, string[]>> }> = {
  generic: {
    label: "Any spreadsheet of accounts",
    hint: "Columns such as Name, Institution, Type, Balance, Account number, Owner.",
    synonyms: {
      description: ["description", "name", "account name", "account", "asset", "item", "nickname"],
      institution: ["institution", "bank", "company", "financial institution", "provider", "creditor", "lender", "custodian"],
      type: ["type", "account type", "category", "kind", "class"],
      value: ["balance", "value", "current balance", "amount", "market value", "current value", "estimated value"],
      accountNumber: ["account number", "account #", "acct", "acct #", "number", "account no", "last 4", "mask"],
      owner: ["owner", "owned by", "holder", "account holder", "whose"],
      asOf: ["as of", "date", "balance date", "updated", "last updated"],
      notes: ["notes", "note", "comments", "memo"],
    },
  },
  networth: {
    label: "Net-worth export from a budgeting app",
    hint: "One row per account with its type and balance, as Empower, Mint, Monarch and similar apps export.",
    synonyms: {
      description: ["account name", "account", "name", "nickname", "display name"],
      institution: ["institution", "institution name", "financial institution", "firm name", "provider"],
      type: ["account type", "type", "account subtype", "category", "class", "group"],
      value: ["balance", "current balance", "value", "amount", "market value"],
      accountNumber: ["account number", "mask", "last 4", "account mask", "number"],
      owner: ["owner", "account holder"],
      asOf: ["date", "as of", "updated", "last update", "last updated"],
      notes: ["notes"],
    },
  },
  positions: {
    label: "Brokerage positions export",
    hint: "One row per holding (Symbol, Quantity, Market value). Rows are added up into one account each.",
    synonyms: {
      description: ["account name", "account", "account type"],
      institution: ["institution", "brokerage", "custodian"],
      type: ["account type", "registration", "type"],
      value: ["current value", "market value", "value", "mkt val", "mkt val (market value)", "total value", "ending value"],
      accountNumber: ["account number", "account #", "account no", "acct #"],
      symbol: ["symbol", "ticker", "cusip"],
      quantity: ["quantity", "shares", "qty", "qty (quantity)"],
      notes: ["description", "security description"],
      asOf: ["as of", "date"],
    },
  },
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9#]+/g, " ").trim();

/** Brokerage exports often start with a title line or two before the header row. */
function findHeaderRow(text: string, preset: string): CsvTable {
  if (preset !== "positions") return parseCsv(text);
  const { records, warnings } = parseCsvRecords(text);
  const idx = records.findIndex((r) => r.cells.some((c) => ["symbol", "ticker"].includes(norm(c))));
  if (idx <= 0) return parseCsv(text);
  const headers = records[idx].cells.map((c) => c.trim());
  const rows = records.slice(idx + 1).filter((r) => r.cells.some((c) => c.trim() !== ""));
  return { headers, rows, warnings };
}

/** Pick a column for each field from the header names. Explicit mapping wins. */
export function guessMapping(headers: string[], preset = "generic", given: Mapping = {}): Mapping {
  const syn = (PRESETS[preset] ?? PRESETS.generic).synonyms;
  const out: Mapping = {};
  const used = new Set<string>();
  for (const f of CSV_FIELDS) {
    if (given[f] !== undefined) {
      if (given[f]) (out[f] = given[f]), used.add(given[f]!);
      continue;
    }
    for (const s of syn[f] ?? []) {
      const h = headers.find((x) => norm(x) === norm(s) && !used.has(x));
      if (h) {
        out[f] = h;
        used.add(h);
        break;
      }
    }
  }
  return out;
}

type Classified = { kind: "asset"; category: string } | { kind: "debt"; debtKind: string };

/** Asset category or debt kind from an account type (and the balance's sign). */
export function classify(type: string, name: string, cents: number | null): Classified {
  const t = `${type} ${name}`.toLowerCase();
  const debt = (debtKind: string): Classified => ({ kind: "debt", debtKind });
  const asset = (category: string): Classified => ({ kind: "asset", category });
  if (/heloc|home equity/.test(t)) return debt("heloc");
  if (/mortgage/.test(t)) return debt("mortgage");
  if (/credit\s*card|\bvisa\b|mastercard|amex|american express|discover card/.test(t)) return debt("credit_card");
  if (/student/.test(t) && /loan/.test(t)) return debt("student_loan");
  if (/(auto|car|vehicle)\s*loan/.test(t)) return debt("auto_loan");
  if (/medical|hospital/.test(t) && (cents ?? 0) <= 0) return debt("medical");
  if (/\bloan\b|liabilit|line of credit|\bdebt\b/.test(t)) return debt("personal_loan");
  if (/\bira\b|401\s*\(?k|403\s*\(?b|457|roth|retirement|pension|\btsp\b|sep\b|simple ira/.test(t)) return asset("retirement");
  if (/annuit/.test(t)) return asset("annuity");
  if (/life insurance|whole life|universal life|term life|\bpolicy\b/.test(t)) return asset("life_insurance");
  if (/crypto|bitcoin|ethereum|coinbase|\bbtc\b|\beth\b/.test(t)) return asset("crypto");
  if (/brokerage|investment|taxable|individual account|joint account|\bjtwros\b|trust account|529|hsa|stock|mutual fund|portfolio/.test(t)) return asset("investment");
  if (/checking|savings|money market|\bcd\b|certificate of deposit|cash|deposit|bank/.test(t)) return asset("bank");
  if (/real estate|home|house|property|land|farm|condo|rental/.test(t)) return asset("real_estate");
  if (/vehicle|\bcar\b|truck|auto|boat|rv\b|motorcycle/.test(t)) return asset("vehicle");
  if (/business|llc|partnership|company/.test(t)) return asset("business");
  if (cents != null && cents < 0) return debt(/card/.test(t) ? "credit_card" : "other");
  return asset("other");
}

export interface CsvImportResult {
  headers: string[];
  mapping: Mapping;
  preset: string;
  proposals: Proposal[];
  skipped: { line: number; reason: string }[];
  warnings: string[];
}

/**
 * Turn a CSV into proposals. people: the household's people, to match an Owner column by name.
 */
export function csvToProposals(text: string, opts: { preset?: string; mapping?: Mapping; people?: any[]; defaultInstitution?: string | null; asOf?: string | null } = {}): CsvImportResult {
  const preset = PRESETS[opts.preset ?? ""] ? opts.preset! : "generic";
  const t = findHeaderRow(text, preset);
  const mapping = guessMapping(t.headers, preset, opts.mapping ?? {});
  const col = (f: CsvField) => (mapping[f] ? t.headers.indexOf(mapping[f]!) : -1);
  const cell = (cells: string[], f: CsvField) => {
    const i = col(f);
    return i >= 0 ? (cells[i] ?? "").trim() : "";
  };
  const skipped: CsvImportResult["skipped"] = [];
  const warnings = [...t.warnings];
  if (col("value") < 0) warnings.push("No balance or value column was found; values are left blank. Choose the column below.");
  if (col("description") < 0 && col("institution") < 0 && col("symbol") < 0) warnings.push("No name or institution column was found. Choose the columns below.");
  const people = opts.people ?? [];
  const ownerId = (name: string) => {
    const n = name.toLowerCase().trim();
    if (!n) return null;
    const hit = people.find((p) => [p.firstName, p.preferredName, `${p.firstName} ${p.lastName}`].filter(Boolean).some((x: string) => x.toLowerCase() === n || n.startsWith(x.toLowerCase() + " ")));
    return hit?.id ?? null;
  };
  const proposals: Proposal[] = [];

  if (preset === "positions") {
    // Add holdings up per account.
    const accounts = new Map<string, { cells: string[]; line: number; total: number; holdings: { sym: string; cents: number }[]; unknown: number }>();
    for (const r of t.rows) {
      const sym = cell(r.cells, "symbol");
      const label = cell(r.cells, "accountNumber") || cell(r.cells, "description") || "Brokerage account";
      if (/total/i.test(label) && !sym) continue;
      if (/total/i.test(sym) || /^account total/i.test(cell(r.cells, "notes"))) continue;
      if (!sym && !cell(r.cells, "value")) {
        skipped.push({ line: r.line, reason: "No symbol or value" });
        continue;
      }
      const v = parseCents(cell(r.cells, "value"));
      const a = accounts.get(label) ?? { cells: r.cells, line: r.line, total: 0, holdings: [], unknown: 0 };
      if (v == null) a.unknown++;
      else {
        a.total += v;
        a.holdings.push({ sym: sym || cell(r.cells, "notes").slice(0, 30) || "?", cents: v });
      }
      accounts.set(label, a);
    }
    for (const [label, a] of accounts) {
      const type = cell(a.cells, "type");
      const name = cell(a.cells, "description") || label;
      const c = classify(type, name, a.total);
      const top = [...a.holdings].sort((x, y) => y.cents - x.cents).slice(0, 5);
      const fmt = (c: number) => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      proposals.push({
        id: "",
        kind: "asset",
        data: {
          category: c.kind === "asset" && c.category !== "other" && c.category !== "bank" ? c.category : "investment",
          description: name === label && /^\W*\d/.test(label) ? "Brokerage account" : name,
          institution: cell(a.cells, "institution") || opts.defaultInstitution || null,
          accountLast4: acctLast4(cell(a.cells, "accountNumber")),
          valueCents: a.total,
          valueAsOf: parseDate(cell(a.cells, "asOf")) ?? opts.asOf ?? null,
          notes: `${a.holdings.length} holding${a.holdings.length === 1 ? "" : "s"}. Largest: ${top.map((h) => `${h.sym} ${fmt(h.cents)}`).join(", ")}${a.unknown ? `. ${a.unknown} row(s) had no value.` : ""}`,
        },
        confidence: a.unknown ? 0.7 : 0.9,
        evidence: `Positions export, ${a.holdings.length + a.unknown} rows for account ${label}`,
      });
    }
    return { headers: t.headers, mapping, preset, proposals, skipped, warnings };
  }

  for (const r of t.rows) {
    const name = cell(r.cells, "description");
    const inst = cell(r.cells, "institution") || opts.defaultInstitution || "";
    if (!name && !inst) {
      skipped.push({ line: r.line, reason: "No name or institution" });
      continue;
    }
    if (/^(total|net worth|assets|liabilities)\b/i.test(name) && !inst) {
      skipped.push({ line: r.line, reason: "A total line, not an account" });
      continue;
    }
    const rawValue = cell(r.cells, "value");
    const cents = parseCents(rawValue);
    if (rawValue && cents == null) warnings.push(`Line ${r.line}: "${rawValue}" isn't an amount; value left blank.`);
    const type = cell(r.cells, "type");
    const c = classify(type, name, cents);
    const last4 = acctLast4(cell(r.cells, "accountNumber"));
    const owner = ownerId(cell(r.cells, "owner"));
    const asOf = parseDate(cell(r.cells, "asOf")) ?? opts.asOf ?? null;
    const notes = cell(r.cells, "notes") || null;
    const evidence = t.headers.map((h, i) => `${h}: ${r.cells[i] ?? ""}`).filter((s) => !/: $/.test(s)).join(" | ").slice(0, 300);
    const confidence = type ? 0.9 : 0.6;
    if (c.kind === "debt") {
      proposals.push({
        id: "",
        kind: "debt",
        data: { kind: c.debtKind, creditor: inst || name, accountLast4: last4, balanceCents: cents == null ? null : Math.abs(cents), balanceAsOf: asOf, ownerPersonId: owner, notes: inst && name && inst !== name ? [name, notes].filter(Boolean).join(". ") : notes },
        confidence,
        evidence,
        note: type ? null : "No account type given; guessed from the name and the balance's sign.",
      });
    } else {
      proposals.push({
        id: "",
        kind: "asset",
        data: { category: c.category, description: name || inst, institution: inst || null, accountLast4: last4, valueCents: cents, valueAsOf: asOf, ownerPersonId: owner, notes },
        confidence,
        evidence,
        note: type ? null : "No account type given; the kind of asset is a guess.",
      });
    }
  }
  return { headers: t.headers, mapping, preset, proposals, skipped, warnings };
}
