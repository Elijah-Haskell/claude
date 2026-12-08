// Rule-based extraction from the text of uploaded documents: bank and brokerage statements,
// credit-card and mortgage statements, life-insurance policy pages, deeds and old wills.
// Each finding becomes a proposal with a confidence and the snippet it came from, for a person
// to check. Rules are deliberately conservative: a value is proposed only when it sits next to
// a label that says what it is ("Ending balance", "Policy number", "Parcel ID").

import type { Proposal } from "./proposals.ts";
import { acctLast4, datesIn, parseCents, parseDate } from "./money.ts";

export type DocKind = "bank_statement" | "brokerage_statement" | "retirement_statement" | "credit_card_statement" | "mortgage_statement" | "life_insurance" | "deed" | "will" | "unknown";
export const DOC_KIND_LABELS: Record<DocKind, string> = {
  bank_statement: "Bank statement",
  brokerage_statement: "Brokerage statement",
  retirement_statement: "Retirement account statement",
  credit_card_statement: "Credit card statement",
  mortgage_statement: "Mortgage statement",
  life_insurance: "Life insurance policy",
  deed: "Deed",
  will: "Will",
  unknown: "Unrecognised document",
};

const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;

/** What kind of document this is, by counting tell-tale phrases. */
export function classifyDocument(text: string): DocKind {
  const t = text.toLowerCase();
  const score: Record<DocKind, number> = {
    will: count(t, /last will and testament|\btestator\b|\btestatrix\b|personal representative|\bexecutor\b|i give,? devise|\bbequeath|codicil|residue of my estate/g) * 2,
    deed: count(t, /warranty deed|quitclaim deed|quit claim deed|transfer on death deed|\bgrantors?\b|\bgrantees?\b|register of deeds|legal description|conveys? and warrants?|parcel (?:id|number|no)/g) * 2,
    life_insurance: count(t, /policy (?:number|no|#)|death benefit|face amount|\binsured\b|policy owner|premium|beneficiary designation|life insurance/g),
    mortgage_statement: count(t, /mortgage|principal balance|escrow|unpaid principal|loan number|property address/g),
    credit_card_statement: count(t, /credit limit|minimum payment|new balance|available credit|payment due date|purchases/g),
    retirement_statement: count(t, /\bira\b|401\s*\(?k\)?|403\s*\(?b\)?|roth|required minimum distribution|retirement|vested/g),
    brokerage_statement: count(t, /brokerage|portfolio|holdings|market value|securities|dividends?|cost basis|unrealized|total account value|account value|ending value|beginning value/g),
    bank_statement: count(t, /checking|savings|deposits?|withdrawals?|beginning balance|ending balance|statement period|fdic|money market|debits?|credits/g),
    unknown: 0,
  };
  // Statements beat retirement/brokerage only when they clearly say so.
  let best: DocKind = "unknown";
  let bestScore = 2;
  for (const k of Object.keys(score) as DocKind[]) if (score[k] > bestScore) (best = k), (bestScore = score[k]);
  if (best === "brokerage_statement" && score.retirement_statement >= 2) best = "retirement_statement";
  return best;
}

/** The line that contains a match, trimmed, as evidence. */
function snippet(text: string, index: number, len = 0): string {
  const start = text.lastIndexOf("\n", index) + 1;
  let end = text.indexOf("\n", index + len);
  if (end < 0) end = text.length;
  return text.slice(start, Math.min(end, start + 240)).trim();
}

const KNOWN_INSTITUTIONS = [
  "Fidelity", "Vanguard", "Charles Schwab", "Schwab", "Edward Jones", "Merrill", "Morgan Stanley", "E*TRADE", "TD Ameritrade", "Raymond James", "Ameriprise", "LPL Financial", "Wells Fargo", "Chase", "JPMorgan Chase", "Bank of America", "U.S. Bank", "US Bank", "Capital One", "Citibank", "PNC", "Truist", "Commerce Bank", "INTRUST Bank", "Emprise Bank", "Capitol Federal", "Equity Bank", "Meritrust", "UMB", "Fidelity Investments", "TIAA", "Principal", "Northwestern Mutual", "New York Life", "MassMutual", "Prudential", "State Farm", "Lincoln Financial", "Transamerica", "Pacific Life", "Nationwide", "Primerica", "American Express", "Discover", "Synchrony", "Mr. Cooper", "Rocket Mortgage", "Freedom Mortgage",
];

/** The firm that issued the document: a known name, or a header line that looks like one. */
export function findInstitution(text: string): { name: string; evidence: string; confidence: number } | null {
  const head = text.split("\n").slice(0, 25);
  const lower = text.toLowerCase();
  void lower;
  let best: { name: string; index: number } | null = null;
  const head3k = text.slice(0, 3000);
  for (const k of KNOWN_INSTITUTIONS) {
    const m = new RegExp(String.raw`(?<![A-Za-z])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z])`, "i").exec(head3k);
    if (m && (!best || m.index < best.index || (m.index === best.index && k.length > best.name.length))) best = { name: k, index: m.index };
  }
  if (best) return { name: best.name, evidence: snippet(text, best.index, best.name.length), confidence: 0.85 };
  const re = /^([A-Z][A-Za-z&.'\- ]{2,60}\b(?:Bank|Bancorp|Credit Union|Savings|Trust Company|Financial|Investments?|Securities|Insurance Company|Life Insurance Company|Mutual|Life|Mortgage|Capital|Wealth Management|Card Services))(?:\b[^\n]{0,40})?$/m;
  for (const line of head) {
    const m = re.exec(line.trim());
    if (m) return { name: m[1].trim(), evidence: line.trim(), confidence: 0.7 };
  }
  return null;
}

function findAccount(text: string): { last4: string; evidence: string } | null {
  const res = [
    /(?:account|acct|loan|card|policy)\s*(?:number|no\.?|#)?\s*(?:ending\s+in|ending)\s*[:#]?\s*([*xX•\-\d ]*\d{4})/i,
    /(?:account|acct|loan)\s*(?:number|no\.?|#)\s*[:#]?\s*([*xX•\-\d ]{4,24}\d)/i,
    /\bending in\s*[:#]?\s*(\d{4})\b/i,
  ];
  for (const re of res) {
    const m = re.exec(text);
    if (m) {
      const l4 = acctLast4(m[1]);
      if (l4) return { last4: l4, evidence: snippet(text, m.index, m[0].length) };
    }
  }
  return null;
}

const AMT = String.raw`\(?-?\$?\s*\d{1,3}(?:,\d{3})*(?:\.\d{2})\)?|\(?-?\$?\s*\d+\.\d{2}\)?`;

/** The first labelled amount, trying the labels in order. */
function labelled(text: string, labels: string[]): { cents: number; evidence: string; label: string } | null {
  for (const l of labels) {
    const re = new RegExp(String.raw`\b${l}\b[^\n$\d(]{0,40}(${AMT})`, "i");
    const m = re.exec(text);
    if (m) {
      const c = parseCents(m[1]);
      if (c != null) return { cents: c, evidence: snippet(text, m.index, m[0].length), label: l };
    }
  }
  return null;
}

/** The statement's closing date: the end of "Statement period ... - ...", or a labelled date. */
export function statementDate(text: string): { date: string; evidence: string } | null {
  const period = /(statement period|statement dates?|for the period|period covered|account period|billing cycle|closing date|statement date|as of)[^\n]{0,80}/i.exec(text);
  if (period) {
    const ds = datesIn(period[0]);
    if (ds.length) return { date: ds[ds.length - 1], evidence: snippet(text, period.index, period[0].length) };
    const next = text.slice(period.index, period.index + 200);
    const ds2 = datesIn(next);
    if (ds2.length) return { date: ds2[Math.min(1, ds2.length - 1)], evidence: snippet(text, period.index, 0) };
  }
  const thr = /\bthrough\s+([A-Z][a-z]+\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})/.exec(text);
  if (thr) {
    const d = parseDate(thr[1]);
    if (d) return { date: d, evidence: snippet(text, thr.index, thr[0].length) };
  }
  return null;
}

// Names: "Robert J. Hayes", "Sarah Hayes-Ortiz", "Mary Ann O'Neil"
const NAME = String.raw`[A-Z][a-z]+(?: +[A-Z]\.?)?(?: +[A-Z][a-z]+)? +(?:[A-Z][a-zA-Z'\-]+|[A-Z]')[a-zA-Z'\-]*(?:,? +(?:Jr|Sr|II|III|IV)\.?)?`;
const RELATIONS = "wife|husband|spouse|son|daughter|child|brother|sister|mother|father|nephew|niece|grandson|granddaughter|grandchild|friend|cousin|aunt|uncle|stepson|stepdaughter|partner";
const RELATION_ROLE: Record<string, string> = { son: "child", daughter: "child", child: "child", stepson: "child", stepdaughter: "child", grandson: "grandchild", granddaughter: "grandchild", grandchild: "grandchild", brother: "sibling", sister: "sibling", mother: "parent", father: "parent" };

function splitName(full: string) {
  const clean = full.replace(/\s+/g, " ").replace(/,?\s+(Jr|Sr|II|III|IV)\.?$/, (_, s) => ` ${s}`).trim();
  const suffixM = /\s(Jr|Sr|II|III|IV)$/.exec(clean);
  const base = suffixM ? clean.slice(0, suffixM.index) : clean;
  const parts = base.split(" ");
  const last = parts.pop()!;
  const first = parts.shift() ?? "";
  return { firstName: first, middleName: parts.join(" ") || null, lastName: last, suffix: suffixM ? suffixM[1] + (suffixM[1].length === 2 ? "." : "") : null };
}

let seq = 0;
const P = (kind: Proposal["kind"], data: any, confidence: number, evidence: string | null, note: string | null = null): Proposal => ({ id: `x${++seq}`, kind, data, confidence: Math.round(confidence * 100) / 100, evidence, note });

// ------------------------------------------------------------------ per-kind rules

function statement(text: string, kind: DocKind): Proposal[] {
  const inst = findInstitution(text);
  const acct = findAccount(text);
  const date = statementDate(text);
  const out: Proposal[] = [];
  const evid = (xs: (string | undefined | null)[]) => [...new Set(xs.filter(Boolean))].join(" … ");
  const conf = (base: number) => base + (inst ? 0.05 : -0.15) + (acct ? 0.05 : -0.1) + (date ? 0.02 : -0.05);

  if (kind === "credit_card_statement" || kind === "mortgage_statement") {
    const bal =
      kind === "mortgage_statement"
        ? labelled(text, ["unpaid principal balance", "principal balance", "outstanding principal", "loan balance"])
        : labelled(text, ["new balance", "statement balance", "current balance", "balance due"]);
    out.push(
      P(
        "debt",
        { kind: kind === "mortgage_statement" ? "mortgage" : "credit_card", creditor: inst?.name ?? (kind === "mortgage_statement" ? "Mortgage lender" : "Credit card issuer"), accountLast4: acct?.last4 ?? null, balanceCents: bal ? Math.abs(bal.cents) : null, balanceAsOf: date?.date ?? null },
        conf(bal ? 0.8 : 0.55),
        evid([inst?.evidence, acct?.evidence, bal?.evidence, date?.evidence]),
        bal ? null : "No balance was found next to a label; check the statement.",
      ),
    );
    return out;
  }

  const bal = labelled(text, [
    "ending balance", "closing balance", "new balance", "total account value", "ending account value", "total portfolio value", "ending value", "account value", "total value", "market value", "current balance", "balance on",
  ]);
  const type = /\bsavings\b/i.test(text) && !/\bchecking\b/i.test(text) ? "Savings" : /money market/i.test(text) ? "Money market" : /\bchecking\b/i.test(text) ? "Checking" : null;
  const retireType = /roth ira/i.test(text) ? "Roth IRA" : /\bira\b/i.test(text) ? "IRA" : /401\s*\(?k\)?/i.test(text) ? "401(k)" : /403\s*\(?b\)?/i.test(text) ? "403(b)" : "Retirement account";
  const category = kind === "bank_statement" ? "bank" : kind === "retirement_statement" ? "retirement" : "investment";
  const description = kind === "bank_statement" ? `${type ?? "Bank"} account` : kind === "retirement_statement" ? retireType : "Brokerage account";
  out.push(
    P(
      "asset",
      { category, description, institution: inst?.name ?? null, accountLast4: acct?.last4 ?? null, valueCents: bal?.cents ?? null, valueAsOf: date?.date ?? null, ownership: kind === "retirement_statement" ? "beneficiary_designation" : undefined },
      conf(bal ? 0.82 : 0.5),
      evid([inst?.evidence, acct?.evidence, bal?.evidence, date?.evidence]),
      [bal ? null : "No ending balance was found; check the statement.", kind === "retirement_statement" ? "Ask for the beneficiary designation form: it decides who receives this account." : null].filter(Boolean).join(" ") || null,
    ),
  );
  // "Transfer on death" / "POD" on a statement is worth a note.
  const tod = /(?:[Tt]ransfer on death|[Pp]ayable on death|\bTOD\b|\bPOD\b)[^\n]{0,120}/.exec(text);
  if (tod && out[0].kind === "asset") {
    out[0].data.ownership = "pod_tod";
    out[0].data.titleNotes = snippet(text, tod.index, tod[0].length).slice(0, 300);
  }
  return out;
}

function lifeInsurance(text: string): Proposal[] {
  const inst = findInstitution(text);
  const pol = /policy\s*(?:number|no\.?|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9\- ]{3,24}[A-Z0-9])/i.exec(text);
  const face = labelled(text, ["face amount", "death benefit", "sum insured", "amount of insurance", "specified amount", "initial death benefit", "basic amount"]);
  const typeM = /\b(whole life|term life|universal life|variable universal life|indexed universal life|\d{1,2}[- ]year (?:level )?term|term)\b/i.exec(text);
  const insured = new RegExp(String.raw`\b[Ii]nsured\s*(?:[Nn]ame)?\s*[:\-]\s*(${NAME})`).exec(text);
  const owner = new RegExp(String.raw`\b(?:[Pp]olicy\s*)?[Oo]wner\s*(?:[Nn]ame)?\s*[:\-]\s*(${NAME})`).exec(text);
  const issue = /(?:issue|policy|effective)\s*date\s*[:\-]?\s*([^\n]{6,30})/i.exec(text);
  const benes: string[] = [];
  const beneRe = new RegExp(String.raw`(primary|contingent)?\s*beneficiar(?:y|ies)\s*[:\-]\s*([^\n]{3,160})`, "gi");
  for (const m of text.matchAll(beneRe)) benes.push(`${m[1] ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() + ": " : ""}${m[2].trim()}`);
  const last4 = pol ? acctLast4(pol[1]) ?? pol[1].replace(/\W/g, "").slice(-4) : null;
  const ev = [inst?.evidence, pol ? snippet(text, pol.index, pol[0].length) : null, face?.evidence, insured ? snippet(text, insured.index) : null].filter(Boolean);
  return [
    P(
      "asset",
      {
        category: "life_insurance",
        description: `${typeM ? typeM[1].replace(/\b\w/g, (c) => c.toUpperCase()) : "Life insurance"} policy${insured ? ` on ${insured[1].trim()}` : ""}`,
        institution: inst?.name ?? null,
        accountLast4: last4,
        faceAmountCents: face?.cents ?? null,
        valueCents: /whole life|universal/i.test(typeM?.[1] ?? "") ? null : 0,
        policyType: typeM ? typeM[1].toLowerCase() : null,
        ownership: "beneficiary_designation",
        titleNotes: benes.length ? benes.join("; ").slice(0, 1000) : null,
        notes: [owner ? `Owner on the policy: ${owner[1].trim()}` : null, insured ? `Insured: ${insured[1].trim()}` : null, issue ? `Issue date: ${parseDate(issue[1].trim()) ?? issue[1].trim()}` : null].filter(Boolean).join(". ") || null,
      },
      0.5 + (pol ? 0.15 : 0) + (face ? 0.2 : 0) + (inst ? 0.1 : 0),
      ev.join(" … "),
      [face ? null : "No face amount found.", benes.length ? "Check the beneficiaries against the plan." : "No beneficiary was found on this page; ask the insurer for the current designation."].filter(Boolean).join(" "),
    ),
  ];
}

/** Legal description, parcel ID, county, grantees and deed type from a deed. */
export function deedFacts(text: string) {
  const parcel = /(?:parcel\s*(?:id|identification|number|no\.?|#)|\bPIN\b|property id|quick\s*ref(?:erence)?(?:\s*(?:id|number|no\.?|#))?|KUPN|tax\s*(?:id|parcel)\s*(?:number|no\.?|#)?)\s*[:#]?\s*([A-Z]?[\w][\w\-.]{3,30}\w)/i.exec(text);
  let legal: { text: string; index: number } | null = null;
  const intro = /(?:described as follows|legally described as|following described (?:real estate|real property|tract|land)[^:\n]{0,80}:|legal description)\s*:?\s*/i.exec(text);
  if (intro) {
    const rest = text.slice(intro.index + intro[0].length);
    const end = rest.search(/\n\s*\n|\n\s*(?=parcel|pin\b|property id|this\b|recorded|subject to|together with|commonly known|grantor|in witness)|,?\s*(?:subject to|together with|commonly known as|to have and to hold|the grantor|grantors? (?:hereby|covenant)|and warrants?)/i);
    const body = (end > 20 ? rest.slice(0, end) : rest.slice(0, 600)).replace(/\s+/g, " ").trim();
    if (body.length > 15) legal = { text: body.slice(0, 2000), index: intro.index };
  }
  if (!legal) {
    const lot = /\b(?:Lot|Lots)\s+\d+[^\n]{0,40}\bBlock\b[^\n]*(?:\n[^\n]+){0,3}?(?:County,\s*Kansas|Addition)[^.\n]*\.?/i.exec(text);
    if (lot) legal = { text: lot[0].replace(/\s+/g, " ").trim(), index: lot.index };
  }
  if (!legal) {
    const plss = /\b(?:The\s+)?(?:(?:North|South|East|West|N|S|E|W)\s*(?:Half|1\/2|Quarter|1\/4)[^\n]{0,120}?)?(?:Section|Sec\.)\s+\d+,?\s+Township\s+\d+\s*(?:South|North|S|N)?,?\s+Range\s+\d+\s*(?:West|East|W|E)?[^.\n]*\.?/i.exec(text);
    if (plss) legal = { text: plss[0].replace(/\s+/g, " ").trim(), index: plss.index };
  }
  const countyAll = [...text.matchAll(/\b([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)\s+County,\s*(?:State of\s+)?Kansas\b/g)];
  const county = countyAll.length ? countyAll[0][1] : null;
  const typeM = /\b(transfer on death deed|warranty deed|general warranty deed|special warranty deed|quit\s*claim deed|trustee'?s deed|executor'?s deed|administrator'?s deed|joint tenancy deed)\b/i.exec(text);
  const grantee = /\b(?:to|unto|conveys? and (?:warrants?|quit ?claims?) to)\s+((?:[A-Z][a-zA-Z.'\-]+\s*){2,6}(?:(?:and|&)\s+(?:[A-Z][a-zA-Z.'\-]+\s*){2,6})?)\s*,?\s*(?:as\s+(joint tenants|tenants in common)[^,.\n]*)?/.exec(text);
  const todBene = /\b(?:grantee beneficiar(?:y|ies)|beneficiar(?:y|ies))\s*[:\-]?\s*([^\n]{3,200})/i.exec(text);
  const address = /(?:commonly known as|property address|street address)\s*[:\-]?\s*([^\n]{6,120})/i.exec(text);
  const recorded = /(?:recorded|filed)[^\n]{0,30}?(?:on|date)?\s*[:\-]?\s*([A-Z][a-z]+\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
  const book = /\b(?:book|doc(?:ument)?\s*(?:no\.?|number|#)|instrument\s*(?:no\.?|number|#)|DOC#)\s*[:#]?\s*([\w\-]+)(?:\s*,?\s*page\s*(\d+))?/i.exec(text);
  return {
    parcelId: parcel ? parcel[1].replace(/[.,]$/, "") : null,
    parcelEvidence: parcel ? snippet(text, parcel.index, parcel[0].length) : null,
    legalDescription: legal?.text ?? null,
    legalEvidence: legal ? snippet(text, legal.index) : null,
    county,
    deedType: typeM ? typeM[1].replace(/\s+/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null,
    grantees: grantee ? grantee[1].trim().replace(/\s+/g, " ") : null,
    tenancy: grantee?.[2]?.toLowerCase() ?? null,
    todBeneficiaries: todBene ? todBene[1].split(/,?\s+(?:the following|in the following)/i)[0].replace(/[:,;]\s*$/, "").trim() : null,
    address: address ? address[1].trim() : null,
    recordedOn: recorded ? parseDate(recorded[1]) : null,
    recording: book ? `${book[0].trim()}` : null,
  };
}

function deed(text: string, existing: any[]): Proposal[] {
  const f = deedFacts(text);
  const isTod = /transfer on death/i.test(f.deedType ?? "") || /transfer on death deed/i.test(text);
  const ownership = isTod ? "pod_tod" : f.tenancy === "joint tenants" ? "joint_survivorship" : f.tenancy === "tenants in common" ? "tenants_in_common" : "individual";
  const notes = [f.deedType ? `${f.deedType}` : null, f.grantees ? `Grantee(s): ${f.grantees}` : null, f.recordedOn ? `Recorded ${f.recordedOn}` : null, f.recording].filter(Boolean).join(". ");
  const titleNotes = isTod && f.todBeneficiaries ? `Transfer-on-death beneficiaries: ${f.todBeneficiaries}` : null;
  const evidence = [f.legalEvidence, f.parcelEvidence].filter(Boolean).join(" … ") || null;
  const confidence = 0.45 + (f.legalDescription ? 0.25 : 0) + (f.parcelId ? 0.15 : 0) + (f.county ? 0.1 : 0);
  // Fill in an existing real-estate record when one matches (same parcel, or same county with no legal description yet).
  const norm = (s: any) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const match =
    existing.find((a) => a.category === "real_estate" && f.parcelId && norm(a.parcelId) === norm(f.parcelId)) ??
    existing.find((a) => a.category === "real_estate" && f.county && norm(a.county) === norm(f.county) && !a.legalDescription);
  if (match) {
    const data: any = {};
    if (f.legalDescription && !match.legalDescription) data.legalDescription = f.legalDescription;
    if (f.parcelId && !match.parcelId) data.parcelId = f.parcelId;
    if (f.county && !match.county) data.county = f.county;
    if (titleNotes && !match.titleNotes) data.titleNotes = titleNotes;
    if (notes) data.notes = [match.notes, `From the deed: ${notes}`].filter(Boolean).join("\n");
    if (Object.keys(data).length)
      return [{ ...P("asset", data, confidence, evidence, `Fills in "${match.description}", which is already in the file.`), action: "update", targetId: match.id }];
  }
  return [
    P(
      "asset",
      {
        category: "real_estate",
        description: f.address ? `Real estate, ${f.address}` : f.county ? `Real estate in ${f.county} County` : "Real estate",
        ownership,
        county: f.county,
        parcelId: f.parcelId,
        legalDescription: f.legalDescription,
        titleNotes,
        notes: notes || null,
      },
      confidence,
      evidence,
      [f.legalDescription ? "Compare the legal description word for word with the recorded deed before using it in a document." : "No legal description was found.", f.parcelId ? null : "No parcel ID was found."].filter(Boolean).join(" "),
    ),
  ];
}

/** Names from an old will: the testator, executors (in order) and beneficiaries. */
export function willFacts(text: string) {
  const flat = text.replace(/\s+/g, " ");
  const testator = new RegExp(String.raw`\bI,\s+(${NAME})`).exec(flat);
  const executors: { name: string; rank: number; evidence: string; relation: string | null }[] = [];
  const exRe = new RegExp(String.raw`(?:appoint|nominate|name)\s+(?:my\s+(${RELATIONS}),?\s+)?(${NAME}),?(?:\s+of\s+[A-Z][a-z]+(?:,\s*[A-Z][a-z]+)?,?)?\s+(?:as|to (?:serve|act) as)\s+(?:the\s+)?(?:sole\s+|independent\s+|successor\s+|alternate\s+)?([Ee]xecut(?:or|rix)|[Pp]ersonal [Rr]epresentative|[Cc]o-[Ee]xecutor)`, "g");
  for (const m of flat.matchAll(exRe)) {
    const before = flat.slice(Math.max(0, m.index - 160), m.index).toLowerCase();
    const alternate = /fail|unable|unwilling|cease|predecease|successor|alternate|if (?:he|she|they)/.test(before + m[0].toLowerCase());
    executors.push({ name: m[2].trim(), rank: alternate ? executors.length + 1 : 1, evidence: flat.slice(Math.max(0, m.index - 60), m.index + m[0].length).trim(), relation: m[1]?.toLowerCase() ?? null });
  }
  const benes: { name: string; relation: string | null; evidence: string }[] = [];
  const beneRe = new RegExp(String.raw`(?:give|devise|bequeath)[^.]{0,200}?\bto\s+(?:my\s+(${RELATIONS}),?\s+)?(${NAME})`, "g");
  for (const m of flat.matchAll(beneRe)) benes.push({ name: m[2].trim(), relation: m[1]?.toLowerCase() ?? null, evidence: flat.slice(m.index, m.index + Math.min(m[0].length + 40, 260)).trim() });
  const relRe = new RegExp(String.raw`\bmy\s+(${RELATIONS}),?\s+(${NAME})`, "g");
  const relations = new Map<string, string>();
  for (const m of flat.matchAll(relRe)) relations.set(m[2].trim(), m[1].toLowerCase());
  const signed = /(\d{1,2})(?:st|nd|rd|th)?\s+day\s+of\s+([A-Z][a-z]+),?\s+(\d{4})/.exec(flat);
  return {
    testator: testator?.[1]?.trim() ?? null,
    executors,
    beneficiaries: benes,
    relations,
    signedOn: signed ? parseDate(`${signed[2]} ${signed[1]}, ${signed[3]}`) : null,
  };
}

function will(text: string, people: any[]): { proposals: Proposal[]; facts: string[] } {
  const f = willFacts(text);
  const known = (n: string) => {
    const s = splitName(n);
    return people.find((p) => p.firstName?.toLowerCase() === s.firstName.toLowerCase() && p.lastName?.toLowerCase() === s.lastName.toLowerCase());
  };
  const out: Proposal[] = [];
  const facts: string[] = [];
  if (f.testator) facts.push(`Will of ${f.testator}${f.signedOn ? `, signed ${f.signedOn}` : ""}.`);
  const seen = new Set<string>();
  const testatorKey = f.testator ? f.testator.toLowerCase() : "";
  const add = (name: string, rel: string | null, evidence: string, what: string, role: string, conf: number) => {
    const key = name.toLowerCase();
    if (seen.has(key) || key === testatorKey) return;
    seen.add(key);
    const k = known(name);
    if (k) {
      facts.push(`${name} (${what}) is already in the file as ${[k.firstName, k.lastName].join(" ")}.`);
      return;
    }
    out.push(P("person", { ...splitName(name), role, relationship: rel, relatedTo: "client1" }, conf, evidence, `Named in the old will${f.signedOn ? ` (signed ${f.signedOn})` : ""} as ${what}.`));
  };
  for (const e of f.executors) {
    const rel = e.relation ?? f.relations.get(e.name) ?? null;
    const what = e.rank === 1 ? "executor" : "alternate executor";
    add(e.name, rel, e.evidence, what, rel && RELATION_ROLE[rel] ? RELATION_ROLE[rel] : "fiduciary", 0.75);
  }
  for (const b of f.beneficiaries) {
    const rel = b.relation ?? f.relations.get(b.name) ?? null;
    add(b.name, rel, b.evidence, "a beneficiary", rel && RELATION_ROLE[rel] ? RELATION_ROLE[rel] : "beneficiary", 0.65);
  }
  return { proposals: out, facts };
}

export interface ExtractResult {
  kind: DocKind;
  kindLabel: string;
  proposals: Proposal[];
  textLength: number;
  /** Things found that are not proposals (people already in the file, the will's date). */
  facts: string[];
}

/** Run the rules on a document's text. bundle: the household (people, assets) to match against. */
export function extractFromText(text: string, bundle: { people?: any[]; assets?: any[] } = {}, forceKind?: DocKind): ExtractResult {
  seq = 0;
  const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t ]+/g, " ");
  const kind = forceKind ?? classifyDocument(clean);
  let proposals: Proposal[] = [];
  let facts: string[] = [];
  switch (kind) {
    case "bank_statement":
    case "brokerage_statement":
    case "retirement_statement":
    case "credit_card_statement":
    case "mortgage_statement":
      proposals = statement(clean, kind);
      break;
    case "life_insurance":
      proposals = lifeInsurance(clean);
      break;
    case "deed":
      proposals = deed(clean, bundle.assets ?? []);
      break;
    case "will":
      ({ proposals, facts } = will(clean, bundle.people ?? []));
      break;
  }
  for (const p of proposals) p.confidence = Math.max(0.1, Math.min(0.97, p.confidence));
  for (const p of proposals) for (const k of Object.keys(p.data)) if (p.data[k] === undefined) delete p.data[k];
  return { kind, kindLabel: DOC_KIND_LABELS[kind], proposals, facts, textLength: clean.length };
}
