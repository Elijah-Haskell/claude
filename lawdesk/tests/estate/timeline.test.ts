// The adaptive timeline's rules and engine, without a database: date maths, each rule's offset
// against the research (research/kansas-admin-deadlines.md, verified 2026-12-08), derived dates,
// and which rules apply on which path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addMonths, addOffset, irsRoll, kansasNonCourtDay } from "../../src/estate/timeline/dates.ts";
import { RULES, NOTES, encodedResearchIds, type Facts } from "../../src/estate/timeline/rules.ts";
import { computeAdministration, computeLiving, earliestClose, resolveTriggers, type AdminIn } from "../../src/estate/timeline/engine.ts";

const TODAY = "2026-12-08";
const facts = (o: Partial<Facts> = {}): Facts => ({
  kind: "death",
  path: "simplified",
  hasWill: true,
  survivingSpouse: false,
  estateTaxReturn: false,
  trustExists: false,
  financialAgent: false,
  wasIncapacitated: false,
  hadGuardianOrConservator: false,
  newGuardianshipAct: null,
  spouseOrChildren: true,
  minorBeneficiaries: false,
  estateTaxExtension: false,
  ...o,
});
let evId = 0;
const ev = (trigger: string, date: string, label: string | null = null) => ({ id: ++evId, trigger, date, label });
function admin(o: Partial<AdminIn> = {}, f: Partial<Facts> = {}): AdminIn {
  const ff = facts(f);
  return { id: 1, kind: ff.kind, path: ff.path, status: "open", subjectName: "Test Decedent", startDate: "2026-11-02", fiduciaryName: "Paul Olsen", facts: ff, events: [], taxYearEnd: null, retirement: [], todRealEstate: [], knownCreditors: [], ...o };
}
const find = (items: any[], ruleId: string, instance = "") => items.find((i) => i.ruleId === ruleId && i.instance === instance);

// ------------------------------------------------------------------ dates

test("calendar months: end-of-month clamps, leap years, year wrap", () => {
  assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
  assert.equal(addMonths("2028-01-31", 1), "2028-02-29");
  assert.equal(addMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(addMonths("2027-08-31", 6), "2028-02-29");
  assert.equal(addMonths("2026-03-31", 1), "2026-04-30");
  assert.equal(addMonths("2026-11-30", 3), "2027-02-28");
  assert.equal(addMonths("2026-12-15", 1), "2027-01-15");
  assert.equal(addMonths("2026-11-02", 60), "2031-11-02");
  assert.equal(addMonths("2028-02-29", 12), "2029-02-28");
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
  assert.equal(addOffset("2026-11-02", 6, 1), "2027-05-03"); // "more than six months" (59-2250)
  assert.equal(addOffset("2026-11-02", 24, -1), "2028-11-01"); // the day before the 2-year date (645)
});

test("IRC 7503 moves IRS dates off weekends and DC holidays, including Emancipation Day", () => {
  assert.equal(irsRoll("2027-04-15"), "2027-04-15"); // Thursday
  assert.equal(irsRoll("2023-04-15"), "2023-04-18"); // Sat; Sun Apr 16 Emancipation Day observed Mon Apr 17
  assert.equal(irsRoll("2028-04-15"), "2028-04-18"); // Saturday; Sunday Apr 16 Emancipation Day observed Monday Apr 17
  assert.equal(irsRoll("2026-07-04"), "2026-07-06"); // Saturday holiday -> Monday
  assert.equal(irsRoll("2027-12-25"), "2027-12-27"); // Saturday (Christmas observed Fri 24) -> Monday
});

test("Kansas court days are only flagged, never moved", () => {
  assert.equal(kansasNonCourtDay("2027-01-02"), "Saturday");
  assert.equal(kansasNonCourtDay("2026-12-25"), "Christmas Day");
  assert.equal(kansasNonCourtDay("2026-12-08"), null);
  const a = admin({ events: [ev("date_of_death", "2026-11-02"), ev("letters_issued", "2026-12-03")] });
  const inv = find(computeAdministration(a, TODAY), "ks-inventory-30d");
  assert.equal(inv.dueOn, "2027-01-02"); // Saturday: not moved
  assert.match(inv.courtDayNote, /Saturday.*60-206/);
});

// ------------------------------------------------------------------ rules against the research

const RESEARCH: Record<string, [string, number | undefined, number | undefined, string]> = {
  // id: [trigger, months, days, kind]
  "ks-will-probate-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-will-file-preserve-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-will-withholding-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-will-innocent-beneficiary-90d": ["will_knowledge", undefined, 90, "deadline"],
  "ks-creditor-lien-only-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-notice-creditors-publish-30d": ["petition_filed", undefined, 30, "deadline"],
  "ks-hearing-notice-first-pub-30d": ["order_fixing_hearing", undefined, 30, "deadline"],
  "ks-hearing-notice-mail-7d": ["first_publication", undefined, 7, "deadline"],
  "ks-hearing-earliest-10d": ["last_publication", undefined, 10, "earliest"],
  "ks-hearing-latest-30d": ["last_publication", undefined, 30, "deadline"],
  "ks-creditor-claims-4mo": ["first_publication", 4, undefined, "deadline"],
  "ks-creditor-claims-actual-30d": ["creditor_actual_notice", undefined, 30, "deadline"],
  "ks-inventory-30d": ["letters_issued", undefined, 30, "deadline"],
  "ks-spouse-notice-10d": ["pr_qualified", undefined, 10, "deadline"],
  "ks-elective-share-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-elective-share-extension-6mo": ["date_of_death", 6, undefined, "deadline"],
  "ks-simplified-close-earliest": ["date_of_death", 6, undefined, "earliest"],
  "ks-descent-earliest-6mo": ["date_of_death", 6, 1, "earliest"],
  "ks-disclaimer-9mo": ["date_of_death", 9, undefined, "deadline"],
  "ks-trust-accept-notice-60d": ["trusteeship_accepted", undefined, 60, "deadline"],
  "ks-trust-irrevocable-notice-60d": ["trustee_knows_irrevocable", undefined, 60, "deadline"],
  "ks-trust-annual-report": ["trusteeship_accepted", 12, undefined, "deadline"],
  "ks-trust-contest-1yr": ["date_of_death", 12, undefined, "deadline"],
  "ks-trust-contest-suit-60d": ["contestant_notice_sent", undefined, 60, "deadline"],
  "ks-poa-breach-claim-2yr": ["poa_account_received", 24, undefined, "deadline"],
  "ks-poa-breach-claim-death-1yr": ["date_of_death", 12, undefined, "deadline"],
  "ks-guardian-emergency-30d": ["emergency_guardian_appointed", undefined, 30, "deadline"],
  "ks-guardian-emergency-notice-48h": ["emergency_guardian_appointed", undefined, 2, "deadline"],
  "ks-guardian-emergency-hearing-5d": ["emergency_guardian_appointed", undefined, 5, "deadline"],
  "ks-guardian-order-copy-14d": ["guardian_appointed", undefined, 14, "deadline"],
  "ks-guardian-rights-statement-30d": ["guardian_appointed", undefined, 30, "deadline"],
  "ks-guardian-review-hearing-90d": ["guardian_appointed", undefined, 90, "deadline"],
  "ks-guardian-plan-60d": ["guardian_appointed", undefined, 60, "deadline"],
  "ks-guardian-annual-report": ["guardian_appointed", 12, undefined, "deadline"],
  "ks-conservator-review-hearing-90d": ["conservator_appointed", undefined, 90, "deadline"],
  "ks-conservator-plan-60d": ["conservator_appointed", undefined, 60, "deadline"],
  "ks-conservator-inventory-60d": ["conservator_appointed", undefined, 60, "deadline"],
  "ks-conservator-inventory-notice-14d": ["inventory_filed", undefined, 14, "deadline"],
  "ks-conservator-annual-report": ["conservator_appointed", 12, undefined, "deadline"],
  "ks-conservator-asset-order-notice-15d": ["court_order_on_assets", undefined, 15, "deadline"],
  "fed-706-9mo": ["date_of_death", 9, undefined, "deadline"],
  "fed-706-ext-6mo": ["date_of_death", 15, undefined, "deadline"],
  "fed-portability-5yr": ["date_of_death", 60, undefined, "deadline"],
  "fed-alt-valuation-6mo": ["date_of_death", 6, undefined, "earliest"],
  "fed-disclaimer-9mo": ["date_of_death", 9, undefined, "deadline"],
  "fed-645-period-end": ["date_of_death", 24, -1, "deadline"],
  "fed-prompt-assessment-18mo": ["prompt_assessment_request", 18, undefined, "deadline"],
  "fed-discharge-9mo": ["discharge_request", 9, undefined, "deadline"],
  "ssa-lump-sum-2yr": ["date_of_death", 24, undefined, "deadline"],
};

test("each rule's trigger, offset and kind match the verified research", () => {
  for (const [id, [trigger, months, days, kind]] of Object.entries(RESEARCH)) {
    const r = RULES.find((x) => x.id === id);
    assert.ok(r, `rule ${id} is encoded`);
    assert.equal(r!.trigger, trigger, `${id} trigger`);
    assert.equal(r!.months, months, `${id} months`);
    assert.equal(r!.days, days, `${id} days`);
    assert.equal(r!.kind, kind, `${id} kind`);
    assert.ok(r!.citation && r!.url.startsWith("https://"), `${id} cites its source`);
  }
  // Plain plan-wide checks.
  for (const r of RULES) assert.equal(r.verified, true);
  const unverifiedIds = ["ks-supervised-close-earliest"];
  for (const id of unverifiedIds) assert.ok(!RULES.some((r) => r.id === id), `${id} is not a deadline`);
  assert.ok(NOTES.some((n) => n.id === "note-supervised-close"));
  assert.equal(encodedResearchIds().length, 68); // 69 research rules, less the unverified supervised-close one
});

test("calc rules: April 15 after death, Dec 31 anchors, 15th day of the 4th month, IRS roll", () => {
  const a = admin(
    { events: [ev("date_of_death", "2026-11-02"), ev("letters_issued", "2026-12-03")], retirement: [{ id: 9, description: "IRA", beneficiaries: ["Paul"], individualBeneficiary: true, eligibleBeneficiary: true }] },
    { estateTaxReturn: true, trustExists: true },
  );
  const items = computeAdministration(a, TODAY);
  assert.equal(find(items, "fed-final-1040").dueOn, "2027-04-15");
  assert.equal(find(items, "fed-1041").dueOn, "2027-04-15");
  assert.equal(find(items, "fed-645-election").dueOn, "2027-04-15");
  assert.equal(find(items, "fed-706-9mo").dueOn, "2027-08-02");
  assert.equal(find(items, "fed-706-ext-6mo").dueOn, "2028-02-02");
  assert.equal(find(items, "fed-alt-valuation-election-limit").dueOn, "2028-08-02"); // 21 months
  assert.equal(find(items, "fed-rmd-year-of-death", "asset:9").dueOn, "2026-12-31");
  assert.equal(find(items, "fed-rmd-year-of-death-waiver", "asset:9").dueOn, "2027-12-31");
  assert.equal(find(items, "fed-ira-10yr", "asset:9").dueOn, "2036-12-31");
  assert.equal(find(items, "fed-ira-edb-start", "asset:9").dueOn, "2027-12-31");
  assert.equal(find(items, "fed-ira-5yr", "asset:9"), undefined); // a person is named
  // Death Jul 15, 2027: the 706 is due Apr 15, 2028, a Saturday, and Monday Apr 17 is the observed Emancipation Day.
  const b = computeAdministration(admin({ startDate: "2027-07-15", events: [ev("date_of_death", "2027-07-15")] }, { estateTaxReturn: true }), TODAY);
  assert.equal(find(b, "fed-706-9mo").dueOn, "2028-04-18");
  assert.equal(find(b, "fed-706-9mo").rolledFrom, "2028-04-15");
  assert.equal(find(b, "fed-final-1040").dueOn, "2028-04-18");
  // A fiscal tax year ending Jun 30 2027: 1041 due Oct 15 2027 (Friday).
  const c = computeAdministration(admin({ taxYearEnd: "2027-06-30", events: [ev("date_of_death", "2026-11-02")] }), TODAY);
  assert.equal(find(c, "fed-1041").dueOn, "2027-10-15");
  // With the Form 4768 extension, alternate valuation runs 27 months.
  const d = computeAdministration(admin({ events: [ev("date_of_death", "2026-11-02")] }, { estateTaxReturn: true, estateTaxExtension: true }), TODAY);
  assert.equal(find(d, "fed-alt-valuation-election-limit").dueOn, "2029-02-02");
});

// ------------------------------------------------------------------ derived dates

test("claims bar: later of first publication + 4 months and each actual notice + 30 days", () => {
  const a = admin({
    events: [ev("date_of_death", "2026-08-31"), ev("petition_filed", "2026-09-10"), ev("first_publication", "2026-09-20"), ev("creditor_actual_notice", "2026-10-01", "Early Bank"), ev("creditor_actual_notice", "2027-01-10", "Late Card Co")],
  });
  const items = computeAdministration(a, TODAY);
  assert.equal(find(items, "ks-creditor-claims-4mo").dueOn, "2027-01-20");
  const bars = items.filter((i) => i.ruleId === "ks-creditor-claims-actual-30d");
  assert.deepEqual(bars.map((b) => [b.title, b.dueOn]), [
    ["Claims bar: Early Bank", "2027-01-20"], // notice + 30 = Oct 31: the 4 months is later
    ["Claims bar: Late Card Co", "2027-02-09"], // notice + 30 is later
  ]);
  assert.equal(find(items, "ks-claims-period-ends").earliestOn, "2027-02-09");
  // Simplified close: later of death + 6 months (Feb 28, 2027, clamped) and the claims period.
  assert.equal(find(items, "ks-simplified-close-earliest").earliestOn, "2027-02-28");
  assert.equal(earliestClose(a, TODAY).chosen!.earliestOn, "2027-02-28");
  // Elective share: later of death + 6 months and notice + 6 months.
  const s = computeAdministration(admin({ events: [ev("date_of_death", "2026-11-02"), ev("spousal_notice_59_2233", "2026-12-20")] }, { survivingSpouse: true }), TODAY);
  assert.equal(find(s, "ks-elective-share-6mo").dueOn, "2027-06-20");
  // Trust contest: earlier of death + 1 year and notice + 4 months.
  const tc = computeAdministration(admin({ events: [ev("date_of_death", "2026-11-02"), ev("trust_contest_notice_sent", "2026-12-01", "Ruth")] }, { trustExists: true, path: "trust_administration" }), TODAY);
  assert.equal(find(tc, "ks-trust-contest-1yr").dueOn, "2027-11-02");
  assert.equal(tc.find((i) => i.ruleId === "ks-trust-contest-1yr" && i.instance.startsWith("ev:"))!.dueOn, "2027-04-01");
});

test("missing steps are projected from today; assumed steps say so", () => {
  const a = admin({ events: [ev("date_of_death", "2026-11-02")] });
  const T = resolveTriggers(a, TODAY);
  assert.equal(T.get("petition_filed")![0].date, TODAY);
  assert.equal(T.get("petition_filed")![0].projected, true);
  assert.equal(T.get("last_publication")![0].date, "2026-12-22");
  assert.equal(T.get("letters_issued")![0].date, "2027-01-01"); // last pub + 10 days
  const items = computeAdministration(a, TODAY);
  const inv = find(items, "ks-inventory-30d");
  assert.equal(inv.projected, true);
  assert.equal(inv.dueOn, "2027-01-31");
  assert.match(inv.assumption, /Projected: assumes petition filed today/);
  // Recorded first publication, no last publication: assumed third weekly publication.
  const b = resolveTriggers(admin({ events: [ev("date_of_death", "2026-11-02"), ev("petition_filed", "2026-11-05"), ev("order_fixing_hearing", "2026-11-05"), ev("first_publication", "2026-11-07")] }), TODAY);
  assert.equal(b.get("last_publication")![0].date, "2026-11-21");
  assert.equal(b.get("last_publication")![0].projected, false);
  assert.match(b.get("last_publication")![0].assumption!, /third weekly publication/);
});

test("recorded steps mark their deadlines done automatically", () => {
  const items = computeAdministration(admin({ events: [ev("date_of_death", "2026-11-02"), ev("petition_filed", "2026-11-05"), ev("first_publication", "2026-11-20"), ev("letters_issued", "2026-12-03")] }), TODAY);
  assert.deepEqual(find(items, "ks-will-probate-6mo").autoDone, { on: "2026-11-05", by: "Petition filed" });
  assert.equal(find(items, "ks-notice-creditors-publish-30d").autoDone.on, "2026-11-20");
  assert.equal(find(items, "ks-hearing-earliest-10d").autoDone.by, "Letters issued");
  assert.equal(find(items, "ks-inventory-30d").autoDone, null);
});

// ------------------------------------------------------------------ applicability by path and facts

test("path decides which rules apply", () => {
  const death = [ev("date_of_death", "2026-11-02")];
  const ids = (path: string, f: Partial<Facts> = {}) => new Set(computeAdministration(admin({ path, events: death }, { path, ...f }), TODAY).map((i) => i.ruleId));
  const simplified = ids("simplified");
  assert.ok(simplified.has("ks-inventory-30d") && simplified.has("ks-will-probate-6mo") && simplified.has("ks-simplified-close-earliest"));
  assert.ok(!simplified.has("ks-descent-earliest-6mo") && !simplified.has("ks-will-file-preserve-6mo"));
  const sea = ids("small_estate_affidavit");
  assert.ok(!sea.has("ks-inventory-30d") && !sea.has("ks-will-probate-6mo") && !sea.has("ks-notice-creditors-publish-30d"));
  assert.ok(sea.has("ks-will-file-preserve-6mo") && sea.has("ks-creditor-lien-only-6mo") && sea.has("fed-final-1040"));
  const descent = ids("determination_of_descent", { hasWill: false });
  assert.ok(descent.has("ks-descent-earliest-6mo") && !descent.has("ks-will-withholding-6mo"));
  const supervised = ids("supervised");
  assert.ok(supervised.has("note-supervised-close") && !supervised.has("ks-simplified-close-earliest"));
  // Facts
  assert.ok(!ids("simplified").has("ks-elective-share-6mo"));
  assert.ok(ids("simplified", { survivingSpouse: true }).has("ks-elective-share-6mo"));
  assert.ok(ids("simplified", { survivingSpouse: true }).has("fed-portability-5yr"));
  assert.ok(!ids("simplified", { survivingSpouse: true, estateTaxReturn: true }).has("fed-portability-5yr"));
  assert.ok(ids("simplified", { estateTaxReturn: true }).has("fed-706-9mo"));
  assert.ok(!ids("simplified").has("fed-706-9mo"));
  assert.ok(ids("trust_administration", { trustExists: true }).has("ks-trust-irrevocable-notice-60d"));
  // Undecided keeps every path's death-dated deadlines, with a caveat.
  const und = computeAdministration(admin({ path: "undecided", events: death }, { path: "undecided" }), TODAY);
  assert.match(find(und, "ks-will-probate-6mo").caveat, /Only if the estate is probated/);
  assert.equal(earliestClose(admin({ path: "undecided", events: death }, { path: "undecided" }), TODAY).options.length, 5);
});

test("incapacity: springing POA, trustee, and the 2026 guardianship act", () => {
  const base = { kind: "incapacity" as const, startDate: "2026-10-01" };
  const g = (petition: string | null, f: Partial<Facts> = {}) =>
    computeAdministration(admin({ ...base, path: "guardianship_conservatorship", events: [ev("springing_event", "2026-10-01"), ...(petition ? [ev("petition_filed", petition)] : []), ev("guardian_appointed", "2026-11-01"), ev("conservator_appointed", "2026-11-01")] }, { kind: "incapacity", path: "guardianship_conservatorship", newGuardianshipAct: petition ? petition >= "2026-01-01" : null, financialAgent: true, ...f }), TODAY);
  const items = g("2026-10-10");
  assert.equal(find(items, "ks-guardian-plan-60d").dueOn, "2026-12-31");
  assert.equal(find(items, "ks-guardian-review-hearing-90d").dueOn, "2027-01-30");
  assert.equal(find(items, "ks-conservator-inventory-60d").dueOn, "2026-12-31");
  assert.equal(find(items, "ks-guardian-annual-report", "y1").dueOn, "2027-11-01");
  assert.equal(find(items, "ks-poa-springing-effective").earliestOn, "2026-10-01");
  // Filed before 2026: the old act governs; its deadlines aren't loaded, only a note.
  const old = g("2025-12-15");
  assert.equal(find(old, "ks-guardian-plan-60d"), undefined);
  assert.ok(find(old, "note-old-guardianship-act"));
  // Projected appointment when nothing is recorded yet.
  const p = computeAdministration(admin({ ...base, path: "guardianship_conservatorship", events: [ev("springing_event", "2026-10-01")] }, { kind: "incapacity", path: "guardianship_conservatorship" }), TODAY);
  assert.equal(find(p, "ks-guardian-plan-60d").projected, true);
  assert.equal(find(p, "ks-guardian-plan-60d").dueOn, "2027-02-06");
});

test("living clients: plan review and life-event follow-ups", () => {
  const items = computeLiving({ householdId: 1, reviewFrequency: "annual", nextReviewOn: "2027-03-01", anyClientAlive: true, ownerName: "Jordan Ellis", events: [{ id: 4, kind: "divorce", date: "2026-12-01", personName: "Linda" }, { id: 5, kind: "petition_filed", date: "2026-12-01", personName: null }] }, TODAY);
  assert.equal(items.length, 2);
  assert.equal(items[0].dueOn, "2027-03-01");
  assert.equal(items[1].dueOn, "2026-12-31");
  assert.match(items[1].what, /59-610\) has not been verified/);
  assert.equal(computeLiving({ householdId: 1, reviewFrequency: "off", nextReviewOn: null, anyClientAlive: true, events: [] }, TODAY).length, 0);
  assert.equal(computeLiving({ householdId: 1, reviewFrequency: "annual", nextReviewOn: null, anyClientAlive: true, events: [] }, TODAY)[0].kind, "asap");
});
