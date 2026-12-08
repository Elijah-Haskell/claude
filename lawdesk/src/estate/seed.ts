// DEMO DATA ONLY: three made-up estate-planning client files. Phone numbers use 555-01xx and
// emails use example.com. Dates are relative to "today" so the demo always looks current.
//
//   1. Robert and Linda Hayes: a married couple with two children (one a minor), a home in
//      Sedgwick County, retirement accounts and life insurance. Questionnaire submitted, in review.
//   2. Margaret Olsen: a widow who died five weeks ago. Her son is executor; a petition has been
//      filed and letters issued, so the administration timeline is running.
//   3. Daniel Reyes: a new single client who has been sent the questionnaire.

import type { DB } from "../db.ts";
import { addDays, type ISODate } from "../dates.ts";
import { Estate, nowIso } from "./store.ts";
import { canStoreSecrets } from "./crypto.ts";
import { seedQuestionnaire } from "./questionnaire/seed.ts";
import { seedAcquisition } from "./acquisition/seed.ts";
import { seedDrafting } from "./drafting/seed.ts";
import { seedAdministration } from "./timeline/demo.ts";
import { seedEstateSync } from "./sync/seed.ts";

export function seedEstate(db: DB, opts: { today: ISODate; users: { jordan: number; riley?: number; sam?: number } }) {
  const est = new Estate(db);
  const actor = { userId: opts.users.jordan };
  const t = opts.today;
  const yearsAgo = (y: number, md: string) => `${Number(t.slice(0, 4)) - y}-${md}`;

  // ---------------------------------------------------------------- 1. Hayes
  const hayes = est.createHousehold(
    {
      name: "Robert and Linda Hayes",
      status: "in_review",
      county: "Sedgwick",
      ownerId: opts.users.jordan,
      clients: [
        { firstName: "Robert", middleName: "James", lastName: "Hayes", dob: yearsAgo(66, "04-02"), maritalStatus: "married", marriageDate: yearsAgo(40, "06-16"), email: "robert.hayes@example.com", phone: "316-555-0142", occupation: "Retired engineer", veteran: true, address: { line1: "1420 N Oak St", city: "Wichita", state: "KS", zip: "67203", county: "Sedgwick" } },
        { firstName: "Linda", middleName: "Marie", lastName: "Hayes", dob: yearsAgo(64, "09-21"), maritalStatus: "married", marriageDate: yearsAgo(40, "06-16"), email: "linda.hayes@example.com", phone: "316-555-0143", occupation: "Teacher", address: { line1: "1420 N Oak St", city: "Wichita", state: "KS", zip: "67203", county: "Sedgwick" } },
      ],
    },
    actor,
  );
  const [robert, linda] = est.clients(hayes.id);
  if (canStoreSecrets()) {
    est.update(hayes.id, "people", robert.id, { ssn: "900-12-3456" }, actor); // 900-series numbers are never issued
    est.update(hayes.id, "people", linda.id, { ssn: "900-65-4321" }, actor);
  }
  const p = (x: any) => est.create(hayes.id, "people", x, actor);
  const sarah = p({ role: "child", firstName: "Sarah", lastName: "Hayes-Ortiz", dob: yearsAgo(36, "02-11"), relationship: "daughter", email: "sarah.ortiz@example.com", phone: "913-555-0177", address: { city: "Overland Park", state: "KS" } });
  const michael = p({ role: "child", firstName: "Michael", lastName: "Hayes", dob: yearsAgo(33, "08-30"), relationship: "son", phone: "316-555-0188" });
  const emma = p({ role: "grandchild", firstName: "Emma", lastName: "Ortiz", dob: yearsAgo(9, "05-05"), relationship: "granddaughter (Sarah's daughter)" });
  const tom = p({ role: "sibling", firstName: "Thomas", lastName: "Hayes", relationship: "Robert's brother", relatedTo: "client1", phone: "620-555-0119" });
  const church = p({ role: "charity", organization: "First Methodist Church of Wichita (demo)", relatedTo: "none" });
  const f = (x: any) => est.create(hayes.id, "fiduciaries", x, actor);
  for (const [me, other] of [
    [robert, linda],
    [linda, robert],
  ]) {
    f({ forPersonId: me.id, role: "executor", personId: other.id, rank: 1 });
    f({ forPersonId: me.id, role: "executor", personId: sarah.id, rank: 2 });
    f({ forPersonId: me.id, role: "financial_agent", personId: other.id, rank: 1 });
    f({ forPersonId: me.id, role: "financial_agent", personId: michael.id, rank: 2 });
    f({ forPersonId: me.id, role: "healthcare_agent", personId: other.id, rank: 1 });
    f({ forPersonId: me.id, role: "healthcare_agent", personId: sarah.id, rank: 2 });
    est.create(hayes.id, "gifts", { forPersonId: me.id, kind: "residuary", beneficiaryPersonId: other.id, sharePct: 100, perStirpes: false, position: 0 }, actor);
    est.create(hayes.id, "gifts", { forPersonId: me.id, kind: "contingent_residuary", beneficiaryPersonId: sarah.id, sharePct: 50, perStirpes: true, position: 1 }, actor);
    est.create(hayes.id, "gifts", { forPersonId: me.id, kind: "contingent_residuary", beneficiaryPersonId: michael.id, sharePct: 50, perStirpes: true, position: 2 }, actor);
  }
  f({ forPersonId: robert.id, role: "digital_executor", personId: michael.id, rank: 1 });
  est.create(hayes.id, "gifts", { forPersonId: robert.id, kind: "specific", beneficiaryPersonId: tom.id, description: "Robert's 1968 Gibson acoustic guitar", position: 3 }, actor);
  est.create(hayes.id, "gifts", { forPersonId: linda.id, kind: "cash", beneficiaryPersonId: church.id, amountCents: 1000000, position: 3 }, actor);
  const a = (x: any) => est.create(hayes.id, "assets", x, actor);
  const home = a({ category: "real_estate", description: "Family home, 1420 N Oak St, Wichita", ownership: "joint_survivorship", ownerPersonId: robert.id, jointOwnerPersonId: linda.id, valueCents: 31500000, valueAsOf: addDays(t, -60), county: "Sedgwick", parcelId: "A-12345-0067 (demo)", legalDescription: "Lot 7, Block 3, Oak Hills Addition to Wichita, Sedgwick County, Kansas (demo description)", isHomestead: true });
  a({ category: "real_estate", description: "Farmland, 80 acres, Harvey County", ownership: "individual", ownerPersonId: robert.id, valueCents: 42000000, county: "Harvey", notes: "Inherited from Robert's father. Cash-rented to a neighbor." });
  a({ category: "bank", description: "Joint checking", institution: "Prairie State Bank (demo)", accountLast4: "4410", ownership: "joint_survivorship", ownerPersonId: robert.id, jointOwnerPersonId: linda.id, valueCents: 2450000, source: "csv" });
  a({ category: "bank", description: "Savings", institution: "Prairie State Bank (demo)", accountLast4: "4428", ownership: "pod_tod", ownerPersonId: linda.id, valueCents: 6800000, titleNotes: "POD to Sarah and Michael equally", source: "csv" });
  a({ category: "retirement", description: "401(k)", institution: "Fidelity (demo)", accountLast4: "9921", ownership: "beneficiary_designation", ownerPersonId: robert.id, valueCents: 61200000, designations: [{ personId: linda.id, kind: "primary", pct: 100 }, { personId: sarah.id, kind: "contingent", pct: 50 }, { personId: michael.id, kind: "contingent", pct: 50 }] });
  a({ category: "retirement", description: "Traditional IRA", institution: "Edward Jones (demo)", accountLast4: "1187", ownership: "individual", ownerPersonId: linda.id, valueCents: 18900000, notes: "Linda isn't sure who the beneficiary is." });
  a({ category: "life_insurance", description: "Term life policy", institution: "Midwest Mutual (demo)", accountLast4: "7731", ownership: "beneficiary_designation", ownerPersonId: robert.id, insuredPersonId: robert.id, faceAmountCents: 50000000, valueCents: 0, designations: [{ personId: linda.id, kind: "primary", pct: 100 }] });
  a({ category: "vehicle", description: "2021 Toyota Highlander", ownership: "individual", ownerPersonId: linda.id, valueCents: 3100000 });
  a({ category: "personal_property", description: "1968 Gibson acoustic guitar", ownership: "individual", ownerPersonId: robert.id, valueCents: 450000 });
  est.create(hayes.id, "debts", { kind: "mortgage", creditor: "Heartland Home Loans (demo)", balanceCents: 8800000, joint: true, securedByAssetId: home.id, balanceAsOf: addDays(t, -30) }, actor);
  est.create(hayes.id, "debts", { kind: "credit_card", creditor: "Visa (demo)", accountLast4: "0045", balanceCents: 230000, ownerPersonId: linda.id }, actor);
  const d = (x: any) => est.create(hayes.id, "digital", x, actor);
  d({ category: "email", service: "Gmail", username: "robert.hayes@example.com", ownerPersonId: robert.id, instruction: "archive_then_close", allowContentDisclosure: true, recipientPersonId: michael.id, onlineToolUsed: true });
  d({ category: "social_media", service: "Facebook", ownerPersonId: linda.id, instruction: "memorialize", recipientPersonId: sarah.id });
  d({ category: "photos", service: "iCloud Photos", ownerPersonId: linda.id, instruction: "transfer", allowContentDisclosure: true, recipientPersonId: sarah.id });
  d({ category: "crypto_wallet", service: "Coinbase", ownerPersonId: robert.id, instruction: "transfer", recipientPersonId: michael.id, notes: "About $3,000 of bitcoin." });
  d({ category: "password_manager", service: "1Password", ownerPersonId: robert.id, instruction: "fiduciary_decides", notes: "Emergency kit is in the fire safe." });
  est.setAnswers(
    hayes.id,
    {
      "funeral.disposition": "burial",
      "funeral.notes": "Robert: military honors at the Kansas Veterans Cemetery if possible.",
      "pets.has_pets": true,
      "pets.notes": "Two dogs, Biscuit and Pepper. Sarah has agreed to take them.",
      "health.organ_donor": "yes",
      "plan.existing_documents": "Wills from 1998 (Hutchinson attorney, retired).",
      "plan.goals": "Keep the farm in the family; avoid probate if we can; make sure Emma's college is helped.",
    },
    actor,
  );
  db.prepare("UPDATE estate_households SET submitted_at = ?, next_review_on = ? WHERE id = ?").run(addDays(t, -3) + "T15:00:00Z", addDays(t, 365), hayes.id);

  // ---------------------------------------------------------------- 2. Olsen (administration)
  const olsen = est.createHousehold(
    {
      name: "Estate of Margaret Olsen",
      status: "administration",
      county: "Reno",
      ownerId: opts.users.jordan,
      clients: [{ firstName: "Margaret", middleName: "Ann", lastName: "Olsen", dob: yearsAgo(84, "01-19"), maritalStatus: "widowed", address: { line1: "212 E 5th Ave", city: "Hutchinson", state: "KS", zip: "67501", county: "Reno" } }],
    },
    actor,
  );
  const [margaret] = est.clients(olsen.id);
  const dod = addDays(t, -36);
  est.update(olsen.id, "people", margaret.id, { deceasedOn: dod }, actor);
  const op = (x: any) => est.create(olsen.id, "people", x, actor);
  const paul = op({ role: "child", firstName: "Paul", lastName: "Olsen", relationship: "son", dob: yearsAgo(58, "03-03"), email: "paul.olsen@example.com", phone: "620-555-0131" });
  const ruth = op({ role: "child", firstName: "Ruth", lastName: "Becker", relationship: "daughter", dob: yearsAgo(55, "07-12"), phone: "785-555-0150", address: { city: "Lawrence", state: "KS" } });
  est.create(olsen.id, "fiduciaries", { forPersonId: margaret.id, role: "executor", personId: paul.id, rank: 1 }, actor);
  est.create(olsen.id, "fiduciaries", { forPersonId: margaret.id, role: "executor", personId: ruth.id, rank: 2 }, actor);
  est.create(olsen.id, "gifts", { forPersonId: margaret.id, kind: "residuary", beneficiaryPersonId: paul.id, sharePct: 50, perStirpes: true }, actor);
  est.create(olsen.id, "gifts", { forPersonId: margaret.id, kind: "residuary", beneficiaryPersonId: ruth.id, sharePct: 50, perStirpes: true }, actor);
  const oa = (x: any) => est.create(olsen.id, "assets", x, actor);
  oa({ category: "real_estate", description: "House, 212 E 5th Ave, Hutchinson", ownerPersonId: margaret.id, ownership: "individual", valueCents: 16500000, dodValueCents: 15800000, dodValueSource: "Realtor opinion of value", county: "Reno", adminStatus: "located" });
  oa({ category: "bank", description: "Checking", institution: "Hutchinson Community Bank (demo)", accountLast4: "2201", ownerPersonId: margaret.id, valueCents: 1840000, dodValueCents: 1840000, adminStatus: "collected" });
  oa({ category: "investment", description: "Brokerage account", institution: "Schwab (demo)", accountLast4: "5508", ownerPersonId: margaret.id, ownership: "pod_tod", titleNotes: "TOD to Paul and Ruth", valueCents: 22300000, dodValueCents: 22140000, adminStatus: "located" });
  oa({ category: "retirement", description: "IRA", institution: "Vanguard (demo)", accountLast4: "7012", ownerPersonId: margaret.id, ownership: "beneficiary_designation", designations: [{ personId: paul.id, kind: "primary", pct: 50 }, { personId: ruth.id, kind: "primary", pct: 50 }], valueCents: 9700000, dodValueCents: 9650000 });
  oa({ category: "vehicle", description: "2012 Buick LaCrosse", ownerPersonId: margaret.id, valueCents: 650000, dodValueCents: 600000 });
  est.create(olsen.id, "debts", { kind: "medical", creditor: "Hutchinson Regional (demo)", balanceCents: 412000, ownerPersonId: margaret.id }, actor);
  est.create(olsen.id, "debts", { kind: "credit_card", creditor: "Mastercard (demo)", balanceCents: 96000, ownerPersonId: margaret.id }, actor);
  const will = est.create(olsen.id, "vault", { ownerPersonId: margaret.id, kind: "will", title: "Last Will and Testament (signed 2019)", originalLocation: "Firm vault, drawer 2", releaseOn: "death", releaseTo: [paul.id] }, actor);
  const now = nowIso();
  const admin = db
    .prepare(
      "INSERT INTO estate_administrations (household_id, subject_person_id, kind, path, fiduciary_person_id, court_county, case_number, has_will, will_vault_item_id, estate_tax_return_required, status, opened_on) VALUES (?, ?, 'death', 'simplified', ?, 'Reno', ?, 1, ?, 0, 'open', ?)",
    )
    .run(olsen.id, margaret.id, paul.id, `${t.slice(0, 4)}-PR-000123 (demo)`, will.id, addDays(t, -30));
  const ev = (kind: string, on: ISODate, details: any = {}) =>
    db.prepare("INSERT INTO estate_events (household_id, person_id, kind, on_date, details, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(olsen.id, margaret.id, kind, on, JSON.stringify(details), opts.users.jordan, now);
  ev("death", dod);
  ev("petition_filed", addDays(t, -28), { county: "Reno" });
  ev("order_fixing_hearing", addDays(t, -27));
  ev("first_publication", addDays(t, -21), { newspaper: "The Hutchinson News" });
  ev("letters_issued", addDays(t, -4));
  void admin;

  // ---------------------------------------------------------------- 3. Reyes (new)
  est.createHousehold(
    { name: "Daniel Reyes", status: "invited", county: "Johnson", ownerId: opts.users.jordan, clients: [{ firstName: "Daniel", lastName: "Reyes", email: "daniel.reyes@example.com", dob: yearsAgo(41, "11-02"), maritalStatus: "single" }] },
    actor,
  );
  // Each area may add demo data for these files below, one call per area.
  seedQuestionnaire(db, { today: t, hayes: hayes.id, users: opts.users });
  seedAcquisition(db, { householdId: hayes.id, userId: opts.users.jordan, today: t });
  seedAdministration(db, { today: t, users: opts.users, hayes: hayes.id, olsen: olsen.id });
  seedEstateSync(db, { hayes: hayes.id });
  // Last: drafts are stamped with a hash of the file, so nothing may change the Hayes file after this.
  seedDrafting(db, { householdId: hayes.id, personId: robert.id, userId: opts.users.jordan, today: t });
  return { hayes: hayes.id, olsen: olsen.id };
}
