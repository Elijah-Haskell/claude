// The adaptive timeline engine: pure functions, no database. Given one administration (who died
// or became incapacitated, the path chosen, the facts, and the events recorded so far) it works
// out every item that applies, with its window (earliest -> due), the basis in words and the rule's
// citation. Triggers that haven't happened yet are "projected": the earliest each could happen if the
// next step were taken today, and items built on them say so.
//
// administration.ts loads the data, runs this, and stores the result in estate_timeline.

import type { ISODate } from "../../dates.ts";
import { addDays, addMonths, addOffset, dayName, earlierOf, fmt, irsRoll, kansasNonCourtDay, laterOf, offsetText, yearOf, ymd } from "./dates.ts";
import { CLAIMS_PERIOD, NOTES, RULES, isProbatePath, type Category, type Facts, type Kind, type Party, type Rule, type Scope } from "./rules.ts";

export interface EventIn {
  id: number;
  /** Trigger name (see TRIGGER_LABELS): the event kind, mapped (death -> date_of_death, ...). */
  trigger: string;
  date: ISODate;
  /** Who/what it is about, e.g. the creditor's name. */
  label?: string | null;
  hypothetical?: boolean;
}

export interface RetirementAsset {
  id: number;
  description: string;
  beneficiaries: string[];
  individualBeneficiary: boolean;
  eligibleBeneficiary: boolean;
}

export interface AdminIn {
  id: number;
  kind: Scope;
  path: string;
  status: "open" | "closed";
  subjectName: string;
  /** Date of death or incapacity, from the person record if no event says otherwise. */
  startDate: ISODate | null;
  fiduciaryName: string | null;
  facts: Facts;
  events: EventIn[];
  /** The estate's first tax year end; null = calendar year. */
  taxYearEnd: ISODate | null;
  retirement: RetirementAsset[];
  todRealEstate: { id: number; description: string }[];
  knownCreditors: string[];
}

export interface Item {
  key: string;
  administrationId: number | null;
  ruleId: string;
  instance: string;
  title: string;
  what: string;
  who: string;
  responsible: string;
  party: Party | "firm";
  own: boolean;
  category: Category;
  kind: Kind;
  earliestOn: ISODate | null;
  dueOn: ISODate | null;
  basis: string;
  citation: string;
  url: string | null;
  verified: boolean;
  caveat: string | null;
  projected: boolean;
  assumption: string | null;
  /** The due date before an IRC 7503 move. */
  rolledFrom: ISODate | null;
  /** A probate filing date that is a weekend or Kansas holiday: what the note says. */
  courtDayNote: string | null;
  autoDone: { on: ISODate; by: string } | null;
  hypothetical: boolean;
}

export const TRIGGER_LABELS: Record<string, string> = {
  date_of_death: "Date of death",
  springing_event: "Incapacity",
  petition_filed: "Petition filed",
  order_fixing_hearing: "Order fixing hearing",
  first_publication: "First publication",
  last_publication: "Last publication",
  hearing_held: "Hearing",
  letters_issued: "Letters issued",
  pr_qualified: "Executor/administrator qualified",
  inventory_filed: "Inventory filed",
  creditor_actual_notice: "Actual notice to creditor",
  claims_period_expired: "Claims period ends",
  spousal_notice_59_2233: "Elective-share notice to spouse",
  spousal_notice_sent: "Elective-share notice to spouse",
  will_knowledge: "Beneficiary learned of withheld will",
  will_filed_59_618a: "Will filed under 59-618a",
  hearing_notice_mailed: "Hearing notice mailed",
  trusteeship_accepted: "Trusteeship accepted",
  trustee_knows_irrevocable: "Trustee learned trust is irrevocable",
  trust_contest_notice_sent: "Trust copy and contest notice sent",
  contestant_notice_sent: "Contestant notified trustee",
  poa_account_received: "Agent's full account received",
  guardian_appointed: "Guardian appointed",
  conservator_appointed: "Conservator appointed",
  emergency_guardian_appointed: "Emergency guardian appointed",
  guardian_plan_filed: "Guardian's plan filed",
  conservator_plan_filed: "Conservator's plan filed",
  court_order_on_assets: "Court order on assets",
  estate_tax_year_end: "Estate's tax year ends",
  prompt_assessment_request: "Form 4810 received by IRS",
  discharge_request: "Form 5495 received by IRS",
  extension_4768_filed: "Form 4768 extension filed",
  form_706_filed: "Form 706 filed",
  form_1041_filed: "Form 1041 filed",
  form_8855_filed: "Form 8855 filed",
  final_1040_filed: "Final Form 1040 filed",
  form_56_filed: "Form 56 filed",
  ein_obtained: "EIN obtained",
  ssa_notified: "Social Security notified",
  estate_tax_final_determination: "Final estate tax determination",
  final_settlement_petition: "Final settlement petition",
  estate_closed: "Estate closed",
};
export const triggerLabel = (t: string) => TRIGGER_LABELS[t] ?? t.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Steps of a probate case in order, with the least time the law allows after the previous step. */
const PROBATE_CHAIN: [string, number][] = [
  ["petition_filed", 0],
  ["order_fixing_hearing", 0],
  ["first_publication", 0],
  ["last_publication", 14], // three weekly publications: first, +7, +14
  ["hearing_held", 10], // K.S.A. 59-2209: not earlier than 10 days after the last publication
  ["letters_issued", 0],
  ["pr_qualified", 0],
];

interface TDate {
  date: ISODate;
  projected: boolean;
  hypothetical: boolean;
  assumption: string | null;
  eventId: number | null;
  label: string | null;
}

const OWN: Party[] = ["pr", "petitioner", "custodian", "trustee", "guardian", "conservator", "agent", "family"];

/** Every trigger date for one administration: recorded, assumed, derived and projected. */
export function resolveTriggers(a: AdminIn, today: ISODate): Map<string, TDate[]> {
  const m = new Map<string, TDate[]>();
  const put = (t: string, d: TDate) => (m.get(t) ?? m.set(t, []).get(t)!).push(d);
  for (const e of [...a.events].sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id))
    put(e.trigger, { date: e.date, projected: false, hypothetical: !!e.hypothetical, assumption: null, eventId: e.id, label: e.label ?? null });
  const first = (t: string) => m.get(t)?.[0] ?? null;

  const start = a.kind === "death" ? "date_of_death" : "springing_event";
  if (!first(start) && a.startDate) put(start, { date: a.startDate, projected: false, hypothetical: false, assumption: null, eventId: null, label: null });
  const startD = first(start);
  if (!startD) return m;

  if (a.kind === "death") {
    const letters = first("letters_issued");
    if (!first("pr_qualified") && letters && !letters.projected)
      put("pr_qualified", { ...letters, eventId: null, assumption: `Qualification date not recorded; using the date letters were issued (${fmt(letters.date)}).` });
    const firstPub = first("first_publication");
    if (!first("last_publication") && firstPub)
      put("last_publication", { ...firstPub, eventId: null, date: addDays(firstPub.date, 14), assumption: `Last publication not recorded; assumes the third weekly publication on ${fmt(addDays(firstPub.date, 14))}.` });
    if (a.facts.trustExists && !first("trustee_knows_irrevocable"))
      put("trustee_knows_irrevocable", { ...startD, eventId: null, assumption: "Assumes the trustee learned of the death on the date of death. Record the actual date if later." });

    // Projection: the next missing step happens today, each later one as early as the law allows.
    if (isProbatePath(a.path) && a.status === "open") {
      let prev = startD.date;
      let firstMissing: string | null = null;
      for (const [step, gap] of PROBATE_CHAIN) {
        const got = first(step);
        if (got) {
          prev = got.date;
          continue;
        }
        firstMissing ??= step;
        const date = laterOf(today, addDays(prev, gap))!;
        put(step, {
          date,
          projected: true,
          hypothetical: false,
          assumption: `Projected: assumes ${triggerLabel(firstMissing).toLowerCase()} today (${fmt(today)}) and each later step as early as the law allows.`,
          eventId: null,
          label: null,
        });
        prev = date;
      }
    }
    if (a.facts.trustExists && !first("trusteeship_accepted") && a.status === "open")
      put("trusteeship_accepted", { date: laterOf(today, startD.date)!, projected: true, hypothetical: false, assumption: `Projected: assumes the successor trustee accepts today (${fmt(today)}).`, eventId: null, label: null });

    // The estate's first tax year end (calendar year unless another is recorded).
    put("estate_tax_year_end", {
      date: a.taxYearEnd ?? ymd(yearOf(startD.date), 12, 31),
      projected: false,
      hypothetical: false,
      assumption: a.taxYearEnd ? null : "Assumes a calendar tax year (ends Dec 31).",
      eventId: null,
      label: null,
    });

    // Derived: claims period expired = later of first publication + 4 months and each actual notice + 30 days.
    const pub = first("first_publication");
    if (pub) {
      const parts = [{ d: addMonths(pub.date, 4), proj: pub.projected, hyp: pub.hypothetical }];
      for (const n of m.get("creditor_actual_notice") ?? []) parts.push({ d: addDays(n.date, 30), proj: n.projected, hyp: n.hypothetical });
      const end = parts.reduce((x, y) => (y.d > x.d ? y : x));
      put("claims_period_expired", { date: end.d, projected: parts.some((p) => p.proj), hypothetical: parts.some((p) => p.hyp), assumption: pub.projected ? pub.assumption : null, eventId: null, label: null });
    }
  } else {
    // Incapacity: project the court appointments on the guardianship path, and a successor trustee.
    if (a.path === "guardianship_conservatorship" && a.status === "open") {
      const pet = first("petition_filed");
      for (const t of ["guardian_appointed", "conservator_appointed"]) {
        if (first(t) || first("emergency_guardian_appointed")) continue;
        put(t, {
          date: laterOf(today, pet?.date ?? today)!,
          projected: true,
          hypothetical: false,
          assumption: pet ? `Projected: assumes the court appoints today (${fmt(today)}).` : `Projected: assumes a petition is filed and an appointment made today (${fmt(today)}).`,
          eventId: null,
          label: null,
        });
      }
    }
    if (a.facts.trustExists && !first("trusteeship_accepted") && a.status === "open")
      put("trusteeship_accepted", { date: laterOf(today, startD.date)!, projected: true, hypothetical: false, assumption: `Projected: assumes the successor trustee accepts today (${fmt(today)}).`, eventId: null, label: null });
  }
  return m;
}

function baseDate(r: Rule, t: ISODate, f: Facts): { date: ISODate; basis: string } {
  const y = yearOf(t);
  const lbl = `${triggerLabel(r.trigger)} ${fmt(t)}`;
  switch (r.calc) {
    case "april15_next_year":
      return { date: ymd(y + 1, 4, 15), basis: `April 15 of the year after death (${lbl})` };
    case "dec31_death_year":
      return { date: ymd(y, 12, 31), basis: `December 31 of the year of death (${lbl})` };
    case "dec31_next_year":
      return { date: ymd(y + 1, 12, 31), basis: `December 31 of the year after death (${lbl})` };
    case "dec31_10th_anniversary":
      return { date: ymd(y + 10, 12, 31), basis: `December 31 of the year of the 10th anniversary of death (${lbl})` };
    case "dec31_5th_anniversary":
      return { date: ymd(y + 5, 12, 31), basis: `December 31 of the year of the 5th anniversary of death (${lbl})` };
    case "fifteenth_4th_month": {
      const d = addMonths(ymd(y, Number(t.slice(5, 7)), 1), 4);
      return { date: ymd(yearOf(d), Number(d.slice(5, 7)), 15), basis: `15th day of the 4th month after the tax year ends (${lbl})` };
    }
  }
  let months = r.months ?? 0;
  if (r.id === "fed-alt-valuation-election-limit" && f.estateTaxExtension) months = 27;
  return { date: addOffset(t, months, r.days ?? 0), basis: `${lbl} + ${offsetText(months, r.days ?? 0)}` };
}

function courtNote(d: ISODate | null): string | null {
  if (!d) return null;
  const why = kansasNonCourtDay(d);
  return why ? `Falls on ${why === dayName(d) ? "a " + why : why + " (" + dayName(d) + ")"}. Shown unmoved: whether K.S.A. 60-206 moves probate deadlines to the next court day hasn't been verified, so plan for this date.` : null;
}

function makeItem(a: AdminIn, r: Rule, instance: string, date: ISODate | null, basis: string, src: { projected: boolean; hypothetical: boolean; assumption: string | null }, caveat: string | null, extra: Partial<Item> = {}): Item {
  let due: ISODate | null = null;
  let earliest: ISODate | null = null;
  let rolledFrom: ISODate | null = null;
  if (r.kind === "deadline" && date) {
    due = r.roll === "irs" ? irsRoll(date) : date;
    if (due !== date) {
      rolledFrom = date;
      basis += `; moved from ${dayName(date)} ${fmt(date)} to ${dayName(due)} ${fmt(due)} under IRC 7503`;
    }
  } else if ((r.kind === "earliest" || r.kind === "asap") && date) earliest = date;
  const own = OWN.includes(r.party);
  const responsible = own && a.fiduciaryName && !["family", "custodian"].includes(r.party) ? `${a.fiduciaryName} (${r.who.toLowerCase()})` : r.who;
  return {
    key: `${a.id}:${r.id}:${instance}`,
    administrationId: a.id,
    ruleId: r.id,
    instance,
    title: r.title,
    what: r.what,
    who: r.who,
    responsible,
    party: r.party,
    own,
    category: r.category,
    kind: r.kind,
    earliestOn: earliest,
    dueOn: due,
    basis,
    citation: r.citation,
    url: r.url,
    verified: true,
    caveat,
    projected: src.projected,
    assumption: src.assumption,
    rolledFrom,
    courtDayNote: r.court ? courtNote(due ?? earliest) : null,
    autoDone: null,
    hypothetical: src.hypothetical,
    ...extra,
  };
}

/** Compute every item for one administration. */
export function computeAdministration(a: AdminIn, today: ISODate): Item[] {
  const T = resolveTriggers(a, today);
  const first = (t: string) => T.get(t)?.[0] ?? null;
  const out: Item[] = [];
  const startTrig = a.kind === "death" ? "date_of_death" : "springing_event";
  if (!first(startTrig)) return out;

  for (const r of RULES) {
    if (r.scope !== "both" && r.scope !== a.kind) continue;
    const applies = r.when(a.facts);
    if (applies === false) continue;
    const caveat = typeof applies === "string" ? applies : null;
    const trigs = T.get(r.trigger) ?? [];
    if (!trigs.length) continue;

    const done = autoDone(r, T);
    const push = (it: Item) => out.push(done && !it.projected ? { ...it, autoDone: done } : it);

    if (r.perAsset) {
      const t = trigs[0];
      if (r.perAsset === "tod_real_estate") {
        for (const asset of a.todRealEstate)
          push(makeItem(a, r, `asset:${asset.id}`, null, `Must have been recorded before ${triggerLabel(r.trigger).toLowerCase()} (${fmt(t.date)})`, t, caveat, { title: `${r.title}: ${asset.description}` }));
        continue;
      }
      for (const asset of a.retirement) {
        if (r.id === "fed-ira-10yr" && !asset.individualBeneficiary) continue;
        if (r.id === "fed-ira-5yr" && asset.individualBeneficiary) continue;
        if (r.id === "fed-ira-edb-start" && !asset.eligibleBeneficiary) continue;
        const b = baseDate(r, t.date, a.facts);
        const who = asset.beneficiaries.length ? ` Beneficiaries on file: ${asset.beneficiaries.join(", ")}.` : " No beneficiary designation on file.";
        push(makeItem(a, r, `asset:${asset.id}`, b.date, b.basis, t, (caveat ?? "") + who, { title: `${asset.description}: ${r.title.charAt(0).toLowerCase()}${r.title.slice(1)}` }));
      }
      continue;
    }

    if (r.combine === "elective_share") {
      const t = trigs[0];
      const parts = [{ d: addMonths(t.date, 6), why: `date of death ${fmt(t.date)} + 6 months` }];
      for (const n of T.get("spousal_notice_59_2233") ?? []) parts.push({ d: addMonths(n.date, 6), why: `notice to spouse ${fmt(n.date)} + 6 months` });
      const best = parts.reduce((x, y) => (y.d > x.d ? y : x));
      push(makeItem(a, r, "", best.d, parts.length > 1 ? `Later of: ${parts.map((p) => `${p.why} (${fmt(p.d)})`).join("; ")}` : `Date of death ${fmt(t.date)} + 6 months (or 6 months after the 59-2233 notice, if later)`, t, caveat));
      continue;
    }
    if (r.combine === "trust_contest") {
      const t = trigs[0];
      const oneYear = addMonths(t.date, 12);
      push(makeItem(a, r, "", oneYear, `Date of death ${fmt(t.date)} + 1 year (sooner for anyone the trustee sends the 58a-604 notice)`, t, caveat));
      for (const n of T.get("trust_contest_notice_sent") ?? []) {
        const d = earlierOf(oneYear, addMonths(n.date, 4))!;
        push(makeItem(a, r, `ev:${n.eventId}`, d, `Earlier of: date of death ${fmt(t.date)} + 1 year (${fmt(oneYear)}); notice sent ${fmt(n.date)} + 4 months (${fmt(addMonths(n.date, 4))})`, n, caveat, { title: `${r.title}${n.label ? ` (${n.label})` : ""}` }));
      }
      continue;
    }
    if (r.combine === "simplified_close") {
      const t = trigs[0];
      const six = addMonths(t.date, 6);
      const claims = first("claims_period_expired");
      const d = laterOf(six, claims?.date);
      const basis = claims ? `Later of: date of death ${fmt(t.date)} + 6 months (${fmt(six)}); claims period ends ${fmt(claims.date)}` : `Date of death ${fmt(t.date)} + 6 months, and not before the claims period ends (no first publication yet)`;
      push(makeItem(a, r, "", d, basis, { projected: !!claims?.projected, hypothetical: !!claims?.hypothetical, assumption: claims?.projected ? claims.assumption : null }, caveat ?? "Also not before the appeal time on the order admitting the will has run (appeal period not verified)."));
      continue;
    }
    if (r.combine === "creditor_bar" && r.trigger === "creditor_actual_notice") {
      const pub = first("first_publication");
      for (const n of trigs) {
        const thirty = addDays(n.date, 30);
        const four = pub ? addMonths(pub.date, 4) : null;
        const d = laterOf(thirty, four)!;
        const basis = four ? `Later of: notice ${fmt(n.date)} + 30 days (${fmt(thirty)}); first publication ${fmt(pub!.date)} + 4 months (${fmt(four)})` : `Notice ${fmt(n.date)} + 30 days`;
        push(makeItem(a, r, `ev:${n.eventId}`, d, basis, { projected: n.projected || !!pub?.projected, hypothetical: n.hypothetical, assumption: pub?.projected ? pub.assumption : null }, caveat, { title: `Claims bar: ${n.label || "creditor given notice"}` }));
      }
      continue;
    }

    const list = r.perEvent ? trigs : [trigs[0]];
    for (const t of list) {
      const inst = r.perEvent ? `ev:${t.eventId ?? t.date}` : "";
      const suffix = r.perEvent && t.label ? ` (${t.label})` : "";
      if (r.kind === "asap") {
        push(makeItem(a, r, inst, t.date, `As soon as possible after ${triggerLabel(r.trigger).toLowerCase()} (${fmt(t.date)})`, t, caveat));
        continue;
      }
      if (r.recurring === "annual") {
        const horizon = addMonths(laterOf(today, t.date)!, 12);
        for (let k = 1; k <= 60; k++) {
          const d = addMonths(t.date, 12 * k);
          if (k > 1 && d > horizon) break;
          push(makeItem(a, r, `y${k}`, d, `${triggerLabel(r.trigger)} ${fmt(t.date)} + ${k} year${k > 1 ? "s" : ""}`, t, caveat, { title: `${r.title} (year ${k})` }));
        }
        continue;
      }
      if (!r.months && !r.days && !r.calc && r.kind === "earliest") {
        push(makeItem(a, r, inst, t.date, `${triggerLabel(r.trigger)} ${fmt(t.date)}`, t, caveat));
        continue;
      }
      const b = baseDate(r, t.date, a.facts);
      let extraCaveat = caveat;
      if (r.id === "ks-creditor-actual-notice" && a.knownCreditors.length) extraCaveat = [caveat, `Known debts on file: ${a.knownCreditors.join(", ")}.`].filter(Boolean).join(" ");
      if (r.id === "ks-disclaimer-9mo" || r.id === "fed-disclaimer-9mo") extraCaveat = [caveat, "Dated from death; a later transfer or a beneficiary under 21 moves it later."].filter(Boolean).join(" ");
      push(makeItem(a, r, inst, b.date, b.basis, t, extraCaveat, suffix ? { title: r.title + suffix } : {}));
    }
  }

  // The derived claims-period milestone.
  const claims = first("claims_period_expired");
  if (claims && a.kind === "death") {
    const applies = CLAIMS_PERIOD.when(a.facts);
    if (applies !== false) {
      const pub = first("first_publication")!;
      const notices = T.get("creditor_actual_notice") ?? [];
      const basis = notices.length
        ? `Later of: first publication ${fmt(pub.date)} + 4 months; ${notices.map((n) => `notice to ${n.label || "creditor"} ${fmt(n.date)} + 30 days`).join("; ")}`
        : `First publication ${fmt(pub.date)} + 4 months`;
      out.push(makeItem(a, CLAIMS_PERIOD as Rule, "", claims.date, basis, claims, typeof applies === "string" ? applies : null));
    }
  }

  // Unverified notes: never deadlines.
  for (const n of NOTES) {
    if (n.scope !== a.kind || n.when(a.facts) === false) continue;
    let date: ISODate | null = null;
    if (n.id === "note-supervised-close") date = claims?.date ?? null;
    out.push({
      key: `${a.id}:${n.id}:`,
      administrationId: a.id,
      ruleId: n.id,
      instance: "",
      title: n.title,
      what: n.text,
      who: "Attorney",
      responsible: "Attorney",
      party: "firm",
      own: true,
      category: "others",
      kind: "note",
      earliestOn: date,
      dueOn: null,
      basis: date ? `Practical date, not a statutory one: claims period ends ${fmt(date)}` : "Not verified: check with counsel",
      citation: n.citation,
      url: n.url ?? null,
      verified: false,
      caveat: "Not verified. Check with counsel before relying on it.",
      projected: !!(date && claims?.projected),
      assumption: null,
      rolledFrom: null,
      courtDayNote: null,
      autoDone: null,
      hypothetical: false,
    });
  }
  return out;
}

function autoDone(r: Rule, T: Map<string, TDate[]>): { on: ISODate; by: string } | null {
  for (const t of r.doneBy ?? []) {
    const hit = (T.get(t) ?? []).find((x) => !x.projected && !x.assumption);
    if (hit) return { on: hit.date, by: triggerLabel(t) };
  }
  return null;
}

// ------------------------------------------------------------------ earliest close

export interface CloseOption {
  path: string;
  earliestOn: ISODate | null;
  projected: boolean;
  basis: string;
  verified: boolean;
  note: string | null;
}

/** "What's the earliest this estate can close?" for the chosen path, or for each path if undecided. */
export function earliestClose(a: AdminIn, today: ISODate): { chosen: CloseOption | null; options: CloseOption[] } {
  if (a.kind !== "death") return { chosen: null, options: [] };
  const paths = a.path === "undecided" ? ["small_estate_affidavit", "simplified", "supervised", "determination_of_descent", "non_probate_only"] : [a.path];
  const options = paths.map((p) => closeFor({ ...a, path: p, facts: { ...a.facts, path: p } }, today));
  return { chosen: a.path === "undecided" ? null : options[0], options };
}

function closeFor(a: AdminIn, today: ISODate): CloseOption {
  const T = resolveTriggers(a, today);
  const death = T.get("date_of_death")?.[0];
  const base = { path: a.path, projected: false, verified: true, note: null as string | null };
  if (!death) return { ...base, earliestOn: null, basis: "No date of death recorded." };
  const claims = T.get("claims_period_expired")?.[0];
  switch (a.path) {
    case "simplified": {
      const six = addMonths(death.date, 6);
      const d = laterOf(six, claims?.date)!;
      return { ...base, earliestOn: d, projected: !!claims?.projected, basis: `Later of six months after death (${fmt(six)}) and the end of the claims period (${claims ? fmt(claims.date) : "not yet known"}). K.S.A. 59-3205.`, note: "Also after the appeal time on the order admitting the will (not verified)." };
    }
    case "supervised":
      return { ...base, earliestOn: claims?.date ?? null, projected: !!claims?.projected, verified: false, basis: `End of the claims period${claims ? ` (${fmt(claims.date)})` : ""}. A practical floor, not a statutory date: 59-2247/59-2249 set none.`, note: "Not verified. Check with counsel." };
    case "determination_of_descent": {
      const d = addOffset(death.date, 6, 1);
      return { ...base, earliestOn: d, basis: `The petition may be filed once the decedent has been dead more than six months (${fmt(d)}), then heard after notice. K.S.A. 59-2250.` };
    }
    case "small_estate_affidavit":
      return { ...base, earliestOn: laterOf(death.date, today), basis: "No waiting period: the affidavit can be used as soon as the conditions are met (probate personal property of $75,000 or less). K.S.A. 59-1507b." };
    case "non_probate_only": {
      const six = addMonths(death.date, 6);
      return { ...base, earliestOn: laterOf(death.date, today), basis: `No court case. Assets pass by title or designation once the paperwork is done. If no probate petition is filed by ${fmt(six)}, creditors keep only liens that existed at death (K.S.A. 59-2239(1)).` };
    }
    case "trust_administration": {
      const year = addMonths(death.date, 12);
      return { ...base, earliestOn: null, verified: false, basis: `No statutory closing date. Contest window for a revocable trust closes by ${fmt(year)} (earlier for anyone sent the 58a-604 notice).`, note: "Check with counsel." };
    }
    default:
      return { ...base, earliestOn: null, verified: false, basis: "No verified timing rule for this path.", note: "Check with counsel." };
  }
}

// ------------------------------------------------------------------ living clients

export interface LivingIn {
  householdId: number;
  reviewFrequency: string;
  nextReviewOn: ISODate | null;
  anyClientAlive: boolean;
  ownerName?: string | null;
  events: { id: number; kind: string; date: ISODate; personName: string | null }[];
}

const LIFE_PROMPTS: Record<string, { title: string; what: string }> = {
  marriage: { title: "Review the plan after a marriage", what: "Update the will, trust, powers of attorney and beneficiary designations for the new spouse. Consider the spouse's elective-share rights (K.S.A. 59-6a202) and any prenuptial agreement." },
  divorce: { title: "Review the plan after a divorce", what: "Update the will, trust, powers of attorney and every beneficiary designation. Whether Kansas law revokes provisions for a former spouse automatically (K.S.A. 59-610) has not been verified: check with counsel and don't rely on it." },
  birth_or_adoption: { title: "Update the plan for a new child", what: "Name or confirm guardians and conservators for minor children, update gifts and trusts for the child, and review beneficiary designations." },
  moved_state: { title: "Review documents after a move to another state", what: "Check that the will, trust, powers of attorney and health care documents work under the new state's law, and update fiduciaries' addresses." },
  asset_change: { title: "Review titling and funding after an asset change", what: "Check how the new or changed asset is titled, whether it should go into the trust, and its beneficiary designation." },
  capacity_restored: { title: "Confirm agents stop acting after capacity is restored", what: "Tell the agents and institutions that the principal is acting for themselves again, and update the file." },
};
const FREQ_MONTHS: Record<string, number> = { quarterly: 3, semiannual: 6, annual: 12 };

export function computeLiving(l: LivingIn, today: ISODate): Item[] {
  const out: Item[] = [];
  const base = (ruleId: string, instance: string, o: Partial<Item>): Item => ({
    key: `0:${ruleId}:${instance}`,
    administrationId: null,
    ruleId,
    instance,
    title: "",
    what: "",
    who: "Responsible attorney",
    responsible: l.ownerName ? `${l.ownerName} (responsible attorney)` : "Responsible attorney",
    party: "firm",
    own: true,
    category: "planning",
    kind: "deadline",
    earliestOn: null,
    dueOn: null,
    basis: "",
    citation: "Firm practice",
    url: null,
    verified: true,
    caveat: null,
    projected: false,
    assumption: null,
    rolledFrom: null,
    courtDayNote: null,
    autoDone: null,
    hypothetical: false,
    ...o,
  });
  if (!l.anyClientAlive) return out;
  if (l.reviewFrequency !== "off") {
    const months = FREQ_MONTHS[l.reviewFrequency] ?? 12;
    if (l.nextReviewOn)
      out.push(base("plan-review", l.nextReviewOn, { title: "Plan review with the clients", what: `Scheduled ${l.reviewFrequency} review: confirm family, assets, fiduciaries and beneficiary designations are still current. After it, set the next review date (${offsetText(months)} later).`, dueOn: l.nextReviewOn, earliestOn: addMonths(l.nextReviewOn, -1), basis: `Next review date on the file (${fmt(l.nextReviewOn)}), ${l.reviewFrequency} reviews` }));
    else out.push(base("plan-review-schedule", "", { title: "Set the next plan review date", what: `This file is on ${l.reviewFrequency} reviews but has no next review date.`, kind: "asap", earliestOn: today, basis: "No next review date on the file" }));
  }
  for (const e of l.events) {
    const p = LIFE_PROMPTS[e.kind];
    if (!p) continue;
    const due = addDays(e.date, 30);
    out.push(base(`life-${e.kind}`, `ev:${e.id}`, { title: p.title + (e.personName ? ` (${e.personName})` : ""), what: p.what, dueOn: due, earliestOn: e.date, basis: `${e.kind.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())} on ${fmt(e.date)} + 30 days (suggested follow-up, not a legal deadline)` }));
  }
  return out;
}
